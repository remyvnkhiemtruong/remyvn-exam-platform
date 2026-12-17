import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbService } from '../common/db.service.ts';
import { evaluateCanReviewAttempt } from '../common/review-policy.ts';
import { NotificationService } from '../notifications/notification.service.ts';
import { isStudentEligibleForClass } from '../online-classes/online-class.service.ts';
import { currentPaper, selectedPaper } from '../../../../packages/exam-core/src/sections.ts';
import type { Paper, SectionPhase } from '../../../../packages/types/src/index.ts';

export interface CreateDiscussionInput {
  title?: string;
  content: string;
  teacherId?: string | null;
  onlineClassId?: string | null;
  attemptId?: string | null;
  questionId?: string | null;
}

const THREAD_INCLUDE = {
  student: {
    select: {
      id: true,
      username: true,
      fullName: true,
      className: true,
      grade: true,
    },
  },
  teacher: {
    select: {
      id: true,
      username: true,
      fullName: true,
    },
  },
  onlineClass: {
    select: {
      id: true,
      title: true,
      subjectName: true,
    },
  },
  exam: {
    select: {
      id: true,
      title: true,
      typeCode: true,
    },
  },
  messages: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      author: {
        select: {
          id: true,
          username: true,
          fullName: true,
          roles: true,
        },
      },
    },
  },
} satisfies Prisma.DiscussionThreadInclude;

const THREAD_SUMMARY_INCLUDE = {
  student: THREAD_INCLUDE.student,
  teacher: THREAD_INCLUDE.teacher,
  onlineClass: THREAD_INCLUDE.onlineClass,
  exam: THREAD_INCLUDE.exam,
  _count: { select: { messages: true } },
  messages: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    include: THREAD_INCLUDE.messages.include,
  },
} satisfies Prisma.DiscussionThreadInclude;

type PopulatedThread = Prisma.DiscussionThreadGetPayload<{ include: typeof THREAD_INCLUDE }>;
type SummaryThread = Prisma.DiscussionThreadGetPayload<{ include: typeof THREAD_SUMMARY_INCLUDE }>;

function serializeThreadSummary(t: PopulatedThread | SummaryThread) {
  const isSummary = '_count' in t;
  const lastMsg = isSummary ? (t.messages[0] ?? null) : (t.messages[t.messages.length - 1] ?? null);
  const messageCount = isSummary ? t._count.messages : t.messages.length;
  return {
    id: t.id,
    title: t.title,
    status: t.status as 'OPEN' | 'ANSWERED' | 'RESOLVED',
    questionId: t.questionId,
    questionNumber: t.questionNumber,
    questionExcerpt: t.questionExcerpt,
    attemptId: t.attemptId,
    exam: t.exam ? { id: t.exam.id, title: t.exam.title, typeCode: t.exam.typeCode } : null,
    onlineClass: t.onlineClass
      ? { id: t.onlineClass.id, title: t.onlineClass.title, subjectName: t.onlineClass.subjectName }
      : null,
    student: {
      id: t.student.id,
      username: t.student.username,
      fullName: t.student.fullName,
      className: t.student.className ?? '',
      grade: t.student.grade,
    },
    teacher: t.teacher
      ? { id: t.teacher.id, username: t.teacher.username, fullName: t.teacher.fullName }
      : null,
    messageCount,
    lastMessage: lastMsg
      ? {
          id: lastMsg.id,
          content: lastMsg.content,
          authorName: lastMsg.author.fullName,
          authorRole: lastMsg.authorRole,
          createdAt: lastMsg.createdAt.toISOString(),
        }
      : null,
    lastMessageAt: t.lastMessageAt.toISOString(),
    createdAt: t.createdAt.toISOString(),
  };
}

function serializeThreadDetail(t: PopulatedThread) {
  return {
    ...serializeThreadSummary(t),
    messages: t.messages.map((m) => ({
      id: m.id,
      authorId: m.authorId,
      authorName: m.author.fullName,
      authorUsername: m.author.username,
      authorRole: m.authorRole as 'STUDENT' | 'TEACHER' | 'ADMIN',
      content: m.content,
      createdAt: m.createdAt.toISOString(),
    })),
  };
}

@Injectable()
export class DiscussionService {
  constructor(
    @Inject(DbService) private db: DbService,
    @Inject(NotificationService) private notifications: NotificationService,
  ) {}

  private async getTeacherClassIds(userId: string): Promise<string[]> {
    const rows = await this.db.onlineClassTeacher.findMany({
      where: { userId },
      select: { classId: true },
    });
    return rows.map((r) => r.classId);
  }

  private async buildAdminScopeWhere(
    actorId: string,
    actorRoles: string[],
  ): Promise<Prisma.DiscussionThreadWhereInput> {
    if (actorRoles.includes('ADMIN')) return {};
    const classIds = await this.getTeacherClassIds(actorId);
    const orClauses: Prisma.DiscussionThreadWhereInput[] = [{ teacherId: actorId }];
    if (classIds.length > 0) {
      // Allow teachers to always access threads belonging to their assigned classes regardless of teacherId
      orClauses.push({ onlineClassId: { in: classIds } });
      // Restrict unassigned general threads to teachers whose classes include the student
      orClauses.push({
        teacherId: null,
        onlineClassId: null,
        student: {
          classMemberships: {
            some: { classId: { in: classIds } },
          },
        },
      });
    }
    return { OR: orClauses };
  }

  private async notifyStaffForDiscussion(
    tx: Prisma.TransactionClient,
    thread: {
      id: string;
      studentId: string;
      teacherId: string | null;
      onlineClassId: string | null;
      title: string;
    },
    studentName: string,
    content: string,
    isNewThread: boolean,
  ) {
    let recipientIds: string[] = [];
    if (thread.teacherId) {
      const activeTeacher = await tx.user.findFirst({
        where: { id: thread.teacherId, active: true },
        select: { id: true },
      });
      if (activeTeacher) {
        recipientIds = [activeTeacher.id];
      }
    }
    if (recipientIds.length === 0 && thread.onlineClassId) {
      const classTeachers = await tx.onlineClassTeacher.findMany({
        where: { classId: thread.onlineClassId, user: { active: true } },
        select: { userId: true },
      });
      recipientIds = classTeachers.map((t) => t.userId);
    }
    if (recipientIds.length === 0) {
      const admins = await tx.user.findMany({
        where: { active: true, roles: { has: 'ADMIN' } },
        select: { id: true },
      });
      recipientIds = admins.map((a) => a.id);
    }
    const filteredRecipients = Array.from(new Set(recipientIds)).filter(
      (uid) => uid !== thread.studentId,
    );
    if (filteredRecipients.length === 0) return;

    await this.notifications.createForUsers(
      filteredRecipients,
      {
        type: 'DISCUSSION_REPLY',
        title: isNewThread
          ? `Thắc mắc mới từ ${studentName}: ${thread.title}`
          : `${studentName} vừa phản hồi: ${thread.title}`,
        body: content.slice(0, 180),
        href: '/admin?tab=discussions',
      },
      tx,
    );
  }

  async listRecipients(studentId: string) {
    const actor = await this.db.user.findUnique({
      where: { id: studentId },
      select: { id: true, active: true, roles: true, examAccess: true, grade: true, className: true },
    });
    if (!actor || !actor.active) {
      throw new ForbiddenException('Tài khoản không hợp lệ hoặc đã bị khóa.');
    }
    const isStaff = actor.roles.includes('ADMIN') || actor.roles.includes('TEACHER');

    const memberships = await this.db.onlineClassMember.findMany({
      where: { userId: studentId, onlineClass: { published: true } },
      include: {
        onlineClass: {
          select: { id: true, title: true, subjectName: true, teacherName: true },
        },
      },
    });
    if (!isStaff && !actor.examAccess && memberships.length === 0) {
      const directGrant = await this.db.examAccessGrant.findFirst({
        where: { userId: studentId },
        select: { id: true },
      });
      if (!directGrant) {
        throw new ForbiddenException(
          'Tài khoản của bạn chưa được cấp quyền truy cập lớp học hoặc đề thi.',
        );
      }
    }

    const [teachers, publishedClasses] = await Promise.all([
      this.db.user.findMany({
        where: {
          active: true,
          OR: [{ roles: { has: 'TEACHER' } }, { roles: { has: 'ADMIN' } }],
        },
        orderBy: { fullName: 'asc' },
        select: { id: true, fullName: true, roles: true },
      }),
      isStaff || actor.examAccess
        ? this.db.onlineClass.findMany({
            where: { published: true },
            orderBy: { startsAt: 'asc' },
            select: {
              id: true,
              title: true,
              subjectName: true,
              teacherName: true,
              accessMode: true,
              allowedGrades: true,
              allowedClasses: true,
            },
          })
        : Promise.resolve([]),
    ]);

    const memberIds = new Set(memberships.map((m) => m.onlineClass.id));
    const classMap = new Map(
      memberships.map((m) => [m.onlineClass.id, m.onlineClass]),
    );
    for (const cls of publishedClasses) {
      if (isStaff || isStudentEligibleForClass(cls, actor, memberIds.has(cls.id))) {
        classMap.set(cls.id, {
          id: cls.id,
          title: cls.title,
          subjectName: cls.subjectName,
          teacherName: cls.teacherName,
        });
      }
    }

    return {
      teachers: teachers.map((t) => ({
        id: t.id,
        fullName: t.fullName,
        isAdmin: t.roles.includes('ADMIN') && !t.roles.includes('TEACHER'),
      })),
      classes: Array.from(classMap.values()),
    };
  }

  async listForStudent(
    studentId: string,
    filters: { status?: string; attemptId?: string } = {},
  ) {
    const where: Prisma.DiscussionThreadWhereInput = {
      studentId,
      ...(filters.status && ['OPEN', 'ANSWERED', 'RESOLVED'].includes(filters.status)
        ? { status: filters.status }
        : {}),
      ...(filters.attemptId ? { attemptId: filters.attemptId } : {}),
    };
    const rows = await this.db.discussionThread.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      take: 100,
      include: THREAD_SUMMARY_INCLUDE,
    });
    return {
      items: rows.map(serializeThreadSummary),
    };
  }

  async listForAttempt(studentId: string, attemptId: string) {
    const attempt = await this.db.examAttempt.findUnique({
      where: { id: attemptId },
      select: { id: true, userId: true, mode: true },
    });
    if (!attempt) throw new NotFoundException('Không tìm thấy lượt làm bài.');
    if (attempt.userId !== studentId) {
      throw new ForbiddenException('Bạn không có quyền xem thắc mắc của bài làm này.');
    }
    const rows = await this.db.discussionThread.findMany({
      where: { studentId, attemptId },
      orderBy: { lastMessageAt: 'desc' },
      include: THREAD_INCLUDE,
    });
    return {
      items: rows.map(serializeThreadDetail),
    };
  }

  async getThreadForStudent(studentId: string, threadId: string) {
    const row = await this.db.discussionThread.findFirst({
      where: { id: threadId, studentId },
      include: THREAD_INCLUDE,
    });
    if (!row) throw new NotFoundException('Không tìm thấy cuộc trao đổi.');
    return serializeThreadDetail(row);
  }

  async createThread(studentId: string, input: CreateDiscussionInput) {
    const content = input.content.trim();
    if (!content) {
      throw new BadRequestException('Vui lòng nhập nội dung câu hỏi thắc mắc.');
    }

    const actor = await this.db.user.findUnique({
      where: { id: studentId },
      select: {
        id: true,
        fullName: true,
        active: true,
        roles: true,
        examAccess: true,
        grade: true,
        className: true,
      },
    });
    if (!actor || !actor.active) {
      throw new ForbiddenException('Tài khoản không hợp lệ hoặc đã bị khóa.');
    }
    const isStaff = actor.roles.includes('ADMIN') || actor.roles.includes('TEACHER');
    if (!isStaff && !actor.examAccess) {
      const enrolledClassCount = await this.db.onlineClassMember.count({
        where: { userId: studentId, onlineClass: { published: true } },
      });
      if (enrolledClassCount === 0) {
        const directGrant = await this.db.examAccessGrant.findFirst({
          where: { userId: studentId },
          select: { id: true },
        });
        if (!directGrant) {
          throw new ForbiddenException(
            'Tài khoản của bạn chưa được cấp quyền truy cập lớp học hoặc đề thi.',
          );
        }
      }
    }

    const teacherId: string | null = input.teacherId?.trim() || null;
    if (teacherId) {
      const teacher = await this.db.user.findFirst({
        where: {
          id: teacherId,
          active: true,
          OR: [{ roles: { has: 'TEACHER' } }, { roles: { has: 'ADMIN' } }],
        },
        select: { id: true },
      });
      if (!teacher) {
        throw new BadRequestException('Giáo viên được chọn không tồn tại hoặc đã ngừng hoạt động.');
      }
    }

    let onlineClassId: string | null = input.onlineClassId?.trim() || null;
    if (onlineClassId) {
      const cls = await this.db.onlineClass.findFirst({
        where: { id: onlineClassId, published: true },
        select: {
          id: true,
          accessMode: true,
          allowedGrades: true,
          allowedClasses: true,
          members: { where: { userId: studentId }, select: { id: true } },
        },
      });
      if (!cls) {
        throw new BadRequestException('Lớp học trực tuyến được chọn không tồn tại.');
      }
      if (!isStaff && !isStudentEligibleForClass(cls, actor, cls.members.length > 0)) {
        throw new ForbiddenException('Bạn không thuộc danh sách học sinh của lớp học trực tuyến này.');
      }
    }

    let examId: string | null = null;
    let attemptId: string | null = null;
    let questionId: string | null = null;
    let questionNumber: number | null = null;
    let questionExcerpt = '';
    let resolvedTitle = (input.title ?? '').trim();

    if (input.attemptId?.trim()) {
      const attempt = await this.db.examAttempt.findUnique({
        where: { id: input.attemptId.trim() },
        include: {
          version: {
            select: {
              paper: true,
              examId: true,
              exam: {
                select: {
                  id: true,
                  title: true,
                  reviewPolicy: true,
                  answersPublished: true,
                  releaseAt: true,
                },
              },
            },
          },
        },
      });
      if (!attempt) throw new NotFoundException('Không tìm thấy lượt làm bài.');
      if (attempt.userId !== studentId) {
        throw new ForbiddenException('Bạn không có quyền gửi thắc mắc từ bài làm này.');
      }
      if (attempt.status === 'IN_PROGRESS') {
        if (attempt.mode !== 'PRACTICE') {
          throw new ForbiddenException(
            'Không thể gửi câu hỏi thắc mắc trực tiếp trong lúc đang thi chính thức.',
          );
        }
      } else {
        const reviewAllowed = await evaluateCanReviewAttempt(
          this.db,
          attempt.version.exam,
          attempt.contestId,
          { isAdmin: false, isStaff: false, userId: studentId },
        );
        if (!reviewAllowed) {
          throw new ForbiddenException(
            'Chỉ được gửi thắc mắc từ bài thi đã công bố đáp án hoặc đang trong chế độ luyện tập.',
          );
        }
      }

      attemptId = attempt.id;
      examId = attempt.version.examId;

      // Auto-link onlineClassId from contest if not explicitly supplied
      if (!onlineClassId && attempt.contestId) {
        const contest = await this.db.contest.findUnique({
          where: { id: attempt.contestId },
          select: { onlineClassId: true },
        });
        if (contest?.onlineClassId) onlineClassId = contest.onlineClassId;
      }

      const rawPaper = attempt.version.paper as unknown as Paper;
      // While IN_PROGRESS on sectioned exams, strictly resolve via currentPaper() so locked future sections never leak!
      const activePaper = attempt.phase
        ? attempt.status === 'IN_PROGRESS'
          ? currentPaper(rawPaper, attempt.phase as unknown as SectionPhase)
          : selectedPaper(rawPaper, attempt.phase as unknown as SectionPhase)
        : rawPaper;

      if (input.questionId?.trim()) {
        const q = (activePaper.questions ?? []).find((item) => item.id === input.questionId!.trim());
        if (!q) {
          throw new BadRequestException('Câu hỏi không thuộc phần đề thi hiện tại.');
        }
        questionId = q.id;
        questionNumber = q.number;
        const rawText = q.prompt?.text?.trim() ?? '';
        const rawFormula = q.prompt?.formula?.trim() ?? '';
        const formattedFormula = rawFormula
          ? rawFormula.startsWith('$')
            ? rawFormula
            : `$$${rawFormula}$$`
          : '';
        if (rawText && formattedFormula) {
          const combined = `${rawText}\n${formattedFormula}`;
          if (combined.length <= 600) {
            questionExcerpt = combined;
          } else if (formattedFormula.length + 4 <= 600) {
            questionExcerpt = `${rawText.slice(0, 600 - formattedFormula.length - 2).trimEnd()}…\n${formattedFormula}`;
          } else {
            questionExcerpt = rawText.slice(0, 600);
          }
        } else {
          questionExcerpt = (rawText || formattedFormula).slice(0, 600);
        }
        if (!resolvedTitle) {
          resolvedTitle = `Thắc mắc Câu ${q.number} — ${attempt.version.exam.title}`.slice(0, 200);
        }
      } else if (!resolvedTitle) {
        resolvedTitle = `Thắc mắc đề thi — ${attempt.version.exam.title}`.slice(0, 200);
      }

      // If student already started a thread for this exact attempt question, append to keep Q&A tidy
      if (questionId) {
        const existing = await this.db.discussionThread.findFirst({
          where: { studentId, attemptId, questionId },
          select: { id: true },
        });
        if (existing) {
          const now = new Date();
          const updated = await this.db.$transaction(async (tx) => {
            await tx.discussionMessage.create({
              data: {
                threadId: existing.id,
                authorId: studentId,
                authorRole: 'STUDENT',
                content,
              },
            });
            const thread = await tx.discussionThread.update({
              where: { id: existing.id },
              data: { status: 'OPEN', lastMessageAt: now },
              include: THREAD_INCLUDE,
            });
            await this.notifyStaffForDiscussion(tx, thread, actor.fullName, content, false);
            return thread;
          });
          return { ...serializeThreadDetail(updated), appended: true };
        }
      }
    }

    if (resolvedTitle.length < 3) {
      throw new BadRequestException('Tiêu đề trao đổi cần tối thiểu 3 ký tự.');
    }

    const now = new Date();
    const created = await this.db.$transaction(async (tx) => {
      const thread = await tx.discussionThread.create({
        data: {
          studentId,
          teacherId,
          onlineClassId,
          examId,
          attemptId,
          questionId,
          questionNumber,
          questionExcerpt,
          title: resolvedTitle,
          status: 'OPEN',
          lastMessageAt: now,
          messages: {
            create: {
              authorId: studentId,
              authorRole: 'STUDENT',
              content,
            },
          },
        },
        include: THREAD_INCLUDE,
      });
      await this.notifyStaffForDiscussion(tx, thread, actor.fullName, content, true);
      await tx.auditLog.create({
        data: {
          userId: studentId,
          event: 'STUDENT_DISCUSSION_CREATED',
          resourceId: thread.id,
          metadata: {
            hasAttempt: Boolean(attemptId),
            questionNumber,
            teacherId,
          },
        },
      });
      return thread;
    });

    return { ...serializeThreadDetail(created), appended: false };
  }

  async replyAsStudent(studentId: string, threadId: string, content: string) {
    const clean = content.trim();
    if (!clean) throw new BadRequestException('Nội dung tin nhắn không được để trống.');
    const existing = await this.db.discussionThread.findFirst({
      where: { id: threadId, studentId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy cuộc trao đổi.');

    const now = new Date();
    const updated = await this.db.$transaction(async (tx) => {
      await tx.discussionMessage.create({
        data: {
          threadId,
          authorId: studentId,
          authorRole: 'STUDENT',
          content: clean,
        },
      });
      const thread = await tx.discussionThread.update({
        where: { id: threadId },
        data: { status: 'OPEN', lastMessageAt: now },
        include: THREAD_INCLUDE,
      });
      await this.notifyStaffForDiscussion(tx, thread, thread.student.fullName, clean, false);
      return thread;
    });
    return serializeThreadDetail(updated);
  }

  async updateStatusAsStudent(
    studentId: string,
    threadId: string,
    status: 'OPEN' | 'RESOLVED',
  ) {
    const existing = await this.db.discussionThread.findFirst({
      where: { id: threadId, studentId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy cuộc trao đổi.');
    const updated = await this.db.discussionThread.update({
      where: { id: threadId },
      data: { status },
      include: THREAD_INCLUDE,
    });
    return serializeThreadDetail(updated);
  }

  async statsForAdmin(actorId: string, actorRoles: string[]) {
    const scopeWhere = await this.buildAdminScopeWhere(actorId, actorRoles);
    const counts = await this.db.discussionThread.groupBy({
      by: ['status'],
      where: scopeWhere,
      _count: { _all: true },
    });
    const countMap = new Map(counts.map((c) => [c.status, c._count._all]));
    return {
      openCount: countMap.get('OPEN') ?? 0,
      answeredCount: countMap.get('ANSWERED') ?? 0,
      resolvedCount: countMap.get('RESOLVED') ?? 0,
    };
  }

  async listForAdmin(
    actorId: string,
    actorRoles: string[],
    filters: { status?: string; source?: string; q?: string } = {},
  ) {
    const scopeWhere = await this.buildAdminScopeWhere(actorId, actorRoles);

    const [counts, rows] = await Promise.all([
      this.db.discussionThread.groupBy({
        by: ['status'],
        where: scopeWhere,
        _count: { _all: true },
      }),
      this.db.discussionThread.findMany({
        where: {
          AND: [
            scopeWhere,
            ...(filters.status && ['OPEN', 'ANSWERED', 'RESOLVED'].includes(filters.status)
              ? [{ status: filters.status }]
              : []),
            ...(filters.source === 'PRACTICE'
              ? [{ attemptId: { not: null } }]
              : filters.source === 'GENERAL'
                ? [{ attemptId: null }]
                : []),
            ...(filters.q?.trim()
              ? [
                  {
                    OR: [
                      { title: { contains: filters.q.trim(), mode: 'insensitive' as const } },
                      {
                        questionExcerpt: {
                          contains: filters.q.trim(),
                          mode: 'insensitive' as const,
                        },
                      },
                      {
                        student: {
                          fullName: { contains: filters.q.trim(), mode: 'insensitive' as const },
                        },
                      },
                      {
                        student: {
                          username: { contains: filters.q.trim(), mode: 'insensitive' as const },
                        },
                      },
                    ],
                  },
                ]
              : []),
          ],
        },
        orderBy: [{ lastMessageAt: 'desc' }],
        take: 150,
        include: THREAD_SUMMARY_INCLUDE,
      }),
    ]);

    const countMap = new Map(counts.map((c) => [c.status, c._count._all]));
    const openCount = countMap.get('OPEN') ?? 0;
    const answeredCount = countMap.get('ANSWERED') ?? 0;
    const resolvedCount = countMap.get('RESOLVED') ?? 0;

    return {
      stats: {
        totalCount: openCount + answeredCount + resolvedCount,
        openCount,
        answeredCount,
        resolvedCount,
      },
      items: rows.map(serializeThreadSummary),
    };
  }

  async getThreadForAdmin(actorId: string, actorRoles: string[], threadId: string) {
    const scopeWhere = await this.buildAdminScopeWhere(actorId, actorRoles);
    const row = await this.db.discussionThread.findFirst({
      where: { AND: [{ id: threadId }, scopeWhere] },
      include: THREAD_INCLUDE,
    });
    if (!row) throw new NotFoundException('Không tìm thấy cuộc trao đổi hoặc bạn không có quyền xem.');
    return serializeThreadDetail(row);
  }

  async replyAsAdmin(
    actorId: string,
    actorRoles: string[],
    threadId: string,
    content: string,
  ) {
    const clean = content.trim();
    if (!clean) throw new BadRequestException('Nội dung phản hồi không được để trống.');
    const scopeWhere = await this.buildAdminScopeWhere(actorId, actorRoles);
    const existing = await this.db.discussionThread.findFirst({
      where: { AND: [{ id: threadId }, scopeWhere] },
      select: { id: true, teacherId: true },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy cuộc trao đổi hoặc bạn không có quyền trả lời.');

    const isAdmin = actorRoles.includes('ADMIN');
    const authorRole = isAdmin && !actorRoles.includes('TEACHER') ? 'ADMIN' : 'TEACHER';
    const responderLabel = isAdmin ? 'Quản trị viên' : 'Giáo viên';
    const now = new Date();
    const updated = await this.db.$transaction(async (tx) => {
      await tx.discussionMessage.create({
        data: {
          threadId,
          authorId: actorId,
          authorRole,
          content: clean,
        },
      });
      const thread = await tx.discussionThread.update({
        where: { id: threadId },
        data: {
          status: 'ANSWERED',
          lastMessageAt: now,
          ...(existing.teacherId ? {} : { teacherId: actorId }),
        },
        include: THREAD_INCLUDE,
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          event: 'ADMIN_DISCUSSION_REPLIED',
          resourceId: threadId,
          metadata: { authorRole },
        },
      });
      await this.notifications.createForUser(
        {
          userId: thread.studentId,
          type: 'DISCUSSION_REPLY',
          title: `${responderLabel} đã trả lời: ${thread.title}`,
          body: clean.slice(0, 180),
          href: `/discussions?thread=${threadId}`,
        },
        tx,
      );
      return thread;
    });
    return serializeThreadDetail(updated);
  }

  async updateStatusAsAdmin(
    actorId: string,
    actorRoles: string[],
    threadId: string,
    status: 'OPEN' | 'ANSWERED' | 'RESOLVED',
  ) {
    const scopeWhere = await this.buildAdminScopeWhere(actorId, actorRoles);
    const existing = await this.db.discussionThread.findFirst({
      where: { AND: [{ id: threadId }, scopeWhere] },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Không tìm thấy cuộc trao đổi.');
    const updated = await this.db.discussionThread.update({
      where: { id: threadId },
      data: { status },
      include: THREAD_INCLUDE,
    });
    return serializeThreadDetail(updated);
  }
}

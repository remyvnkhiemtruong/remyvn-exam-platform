'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Eye, EyeOff } from 'lucide-react';
import { api, setCsrfToken } from '@/lib/api';
import { useUser } from '@/components/providers';
import { Button } from '@/components/ui/button';
import { site } from '@/lib/site';
import type { User } from '@/lib/types';

const schema = z.object({
  username: z.string().trim().min(1, 'Nhập tên đăng nhập.'),
  password: z.string().min(1, 'Nhập mật khẩu.'),
});

function sanitizeNext(rawNext: string | null, isStaff: boolean): string {
  const fallback = isStaff ? '/admin' : '/contests';
  if (!rawNext) return fallback;
  if (!rawNext.startsWith('/') || rawNext.startsWith('//') || rawNext.includes('\\')) {
    return fallback;
  }
  const pathOnly = rawNext.split('?')[0]?.split('#')[0] ?? '';
  if (!pathOnly || pathOnly === '/' || pathOnly === '/login' || pathOnly === '/login/') {
    return fallback;
  }
  const examRouteRe =
    /^\/(?:exams\/[^/]+|vsat\/exams\/[^/]+|(?:vsat|thpt|vact|hsca|hsa|qda)\/(?:instructions|exam-room|results)\/[^/]+)$/;
  if (isStaff) {
    if (pathOnly === '/admin' || examRouteRe.test(pathOnly)) return rawNext;
    return fallback;
  }
  if (
    pathOnly === '/contests' ||
    pathOnly === '/online-class' ||
    pathOnly === '/discussions' ||
    pathOnly === '/student' ||
    examRouteRe.test(pathOnly)
  ) {
    return rawNext;
  }
  return fallback;
}

export function LoginForm({ staffOnly = false }: { staffOnly?: boolean }) {
  const client = useQueryClient();
  const user = useUser();
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  function navigateAfterLogin(isStaff: boolean) {
    const next = new URLSearchParams(window.location.search).get('next');
    const target = sanitizeNext(next, isStaff);
    const current = `${window.location.pathname}${window.location.search}`;
    if (target === current) {
      window.location.reload();
      return;
    }
    window.location.replace(target);
  }

  useEffect(() => {
    if (!user.data) return;
    const isStaff = user.data.roles.includes('ADMIN') || user.data.roles.includes('TEACHER');
    navigateAfterLogin(isStaff);
  }, [user.data]);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });

  useEffect(() => {
    const presetUser = new URLSearchParams(window.location.search).get('username');
    if (presetUser) setValue('username', presetUser);
  }, [setValue]);

  async function submit(input: z.infer<typeof schema>) {
    setError('');
    try {
      const result = await api<{ user: User; csrfToken: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      setCsrfToken(result.csrfToken);
      client.setQueryData(['me'], result.user);
      const isStaff =
        result.user.roles.includes('ADMIN') || result.user.roles.includes('TEACHER');
      navigateAfterLogin(isStaff);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Đăng nhập chưa thành công.');
    }
  }

  return (
    <form className="login-panel" onSubmit={handleSubmit(submit)}>
      {staffOnly && (
        <span
          style={{
            display: 'inline-block',
            alignSelf: 'flex-start',
            padding: '4px 10px',
            borderRadius: '999px',
            fontSize: '0.78rem',
            fontWeight: 600,
            background: 'var(--portal-warning-bg, #fffbeb)',
            color: 'var(--portal-warning, #b45309)',
            border: '1px solid var(--portal-warning-border, #fde68a)',
            marginBottom: '6px',
          }}
        >
          Đang cập nhật hệ thống
        </span>
      )}
      <h1>{staffOnly ? 'Đăng nhập Quản trị & Giáo viên' : site.name}</h1>
      {staffOnly && (
        <p className="login-note" style={{ marginTop: '-4px', marginBottom: '4px' }}>
          Cổng học sinh đang tạm khóa để bảo trì. Chỉ tài khoản Quản trị viên và Giáo viên được phép
          đăng nhập.
        </p>
      )}
      <label>
        Tên đăng nhập
        <input
          {...register('username')}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={!!errors.username}
          aria-describedby={errors.username ? 'username-error' : undefined}
        />
        {errors.username && (
          <span id="username-error" className="field-error">
            {errors.username.message}
          </span>
        )}
      </label>
      <label>
        Mật khẩu
        <span className="password-input">
          <input
            type={showPassword ? 'text' : 'password'}
            {...register('password')}
            autoComplete="current-password"
            aria-invalid={!!errors.password}
            aria-describedby={errors.password ? 'password-error' : undefined}
          />
          <button
            type="button"
            className="password-toggle"
            aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
            aria-pressed={showPassword}
            onClick={() => setShowPassword(!showPassword)}
          >
            {showPassword ? (
              <EyeOff size={19} aria-hidden="true" />
            ) : (
              <Eye size={19} aria-hidden="true" />
            )}
          </button>
        </span>
        {errors.password && (
          <span id="password-error" className="field-error">
            {errors.password.message}
          </span>
        )}
      </label>
      {error && (
        <div role="alert" className="notice error">
          <p>{error}</p>
        </div>
      )}
      <Button disabled={isSubmitting} aria-busy={isSubmitting} type="submit">
        {isSubmitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
      </Button>
      {!staffOnly && (
        <p className="login-note">
          Chưa có tài khoản?{' '}
          <Link href="/dang-ky" style={{ color: 'var(--primary)', fontWeight: 600 }}>
            Nhận tài khoản tạm thời
          </Link>
        </p>
      )}
      <p className="login-note">Quên mật khẩu? Liên hệ quản trị viên.</p>
    </form>
  );
}

export const sectionedConfig = {
  HSA: { code: 'HSA', minutes: [75, 60, 60], choiceSeconds: 60, introSeconds: 60 },
  QDA: { code: 'QDA', minutes: [80, 55, 60], choiceSeconds: 45, introSeconds: 60 },
} as const;
export const scienceSubjects = [
  ['vat-li', 'Vật lí'],
  ['hoa-hoc', 'Hóa học'],
  ['sinh-hoc', 'Sinh học'],
  ['lich-su', 'Lịch sử'],
  ['dia-li', 'Địa lí'],
] as const;
export function branchChoices(code: 'HSA' | 'QDA') {
  const combos =
    code === 'QDA'
      ? [
          [0, 1],
          [1, 2],
          [0, 2],
          [3, 4],
        ]
      : scienceSubjects.flatMap((_, a) =>
          scienceSubjects.flatMap((_, b) =>
            scienceSubjects.flatMap((_, c) => (a < b && b < c ? [[a, b, c]] : [])),
          ),
        );
  return [
    ...combos.map((indexes) => ({
      id: indexes.map((i) => scienceSubjects[i]![0]).join('_'),
      title: indexes.map((i) => scienceSubjects[i]![1]).join(' – '),
      subjects: indexes.map((i) => scienceSubjects[i]![0]),
    })),
    { id: 'tieng-anh', title: 'Tiếng Anh', subjects: ['tieng-anh'] },
  ];
}

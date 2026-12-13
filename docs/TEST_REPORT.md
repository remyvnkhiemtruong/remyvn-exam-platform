# Báo cáo Kiểm thử (Test Report)

## 1. Các lệnh đã chạy thực tế

1. **Unit tests (`node --test tests/unit/*.test.ts`)**
   - Kết quả: **65 passed, 0 failed** (bao gồm 4 test mới trong `tests/unit/six-exams.test.ts` và fix assertion 6 kỳ thi trong `tests/unit/core.test.ts`).
2. **Vitest (`vitest run`)**
   - Kết quả: **1 passed, 0 failed** (`tests/vitest/scoring.test.ts`).
3. **TypeScript Typecheck (`tsc --noEmit` trên toàn bộ 5 workspaces)**
   - `packages/types/tsconfig.json`: **0 errors**
   - `packages/exam-config/tsconfig.json`: **0 errors**
   - `packages/exam-core/tsconfig.json`: **0 errors**
   - `apps/api/tsconfig.json`: **0 errors**
   - `apps/web/tsconfig.json`: **0 errors**

## 2. Các kiểm thử chưa chạy trong phiên này
- Integration tests (`pnpm test:integration`) và E2E tests (`pnpm test:e2e`) yêu cầu PostgreSQL database đang chạy và môi trường server local.

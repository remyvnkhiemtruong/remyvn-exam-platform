'use client';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { LockKeyhole, Eye, EyeOff } from 'lucide-react';
import Link from 'next/link';
import { api, setCsrfToken } from '@/lib/api';
import { Button } from '@/components/ui/button';
import type { User } from '@/lib/types';
const schema = z.object({
  username: z.string().trim().min(1, 'Nhập tên đăng nhập.'),
  password: z.string().min(1, 'Nhập mật khẩu.'),
});
export function LoginForm() {
  const client = useQueryClient(),
    [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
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
      const next = new URLSearchParams(location.search).get('next');
      if (isStaff) {
        location.assign('/admin');
      } else {
        location.assign(
          next?.startsWith('/') && !next.startsWith('//') && !next.includes('\\') ? next : '/contests',
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Đăng nhập chưa thành công.');
    }
  }
  return (
    <form className="login-panel" onSubmit={handleSubmit(submit)}>
      <span className="login-icon">
        <LockKeyhole size={27} aria-hidden="true" />
      </span>
      <h1>Đăng nhập</h1>
      <p className="login-description">Mở bài làm và kết quả cá nhân.</p>
      <label>
        Tên đăng nhập
        <input
          {...register('username')}
          aria-label="Tên đăng nhập"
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
            aria-label="Mật khẩu"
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
            {showPassword ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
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
      <p className="login-note">Quên mật khẩu? Liên hệ quản trị viên.</p>
      <Link className="text-link" href="/help">
        Hướng dẫn đăng nhập và làm bài
      </Link>
    </form>
  );
}

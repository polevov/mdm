import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface AuthGateProps {
  initialized: boolean;
  envManaged: boolean;
  onAuthenticated: (token: string) => void;
}

export function AuthGate({ initialized, envManaged, onAuthenticated }: AuthGateProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!initialized && password !== confirmPassword) {
      setError('Пароли не совпадают');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = initialized ? '/api/auth/login' : '/api/auth/setup';
      const data = await apiRequest<{ token: string }>(endpoint, null, {
        method: 'POST',
        body: JSON.stringify({ password, rememberMe }),
      });
      onAuthenticated(data.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка входа');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-6 py-12">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8">
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
            <span>OpenMDM</span>
            <span aria-hidden="true">·</span>
            <span>Android Device Owner Console</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {initialized ? 'Вход в панель управления' : 'Первичная настройка администратора'}
          </h1>
          <p className="text-sm leading-relaxed text-slate-600">
            {initialized
              ? envManaged
                ? 'Введите пароль администратора из переменной окружения MDM_ADMIN_PASSWORD.'
                : 'Введите пароль администратора для управления парком ТСД, киоск-профилями и APK.'
              : 'Задайте пароль администратора для этого экземпляра OpenMDM. Пароль сохраняется на сервере в захешированном виде.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="admin-password" className="block text-xs font-semibold text-slate-700">
              Пароль администратора
            </label>
            <input
              id="admin-password"
              type="password"
              required
              minLength={initialized ? 1 : 6}
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={initialized ? 'Введите пароль' : 'Минимум 6 символов'}
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          {!initialized && (
            <div className="space-y-1.5">
              <label
                htmlFor="admin-password-confirm"
                className="block text-xs font-semibold text-slate-700"
              >
                Повторите пароль
              </label>
              <input
                id="admin-password-confirm"
                type="password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Повторите пароль"
                className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
          )}

          <label className="flex items-center gap-2.5 text-xs text-slate-600 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600/20"
            />
            <span>Запомнить вход на этом компьютере (30 дней)</span>
          </label>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 cursor-pointer"
          >
            {initialized ? (
              <Lock className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {submitting
                ? 'Проверка...'
                : initialized
                  ? 'Войти'
                  : 'Создать пароль и войти'}
            </span>
          </button>
        </form>

        <div className="mt-6 border-t border-slate-100 pt-4 text-xs text-slate-500">
          Полнофункциональный MDM без ограничений: Multi-App Lock Task, WPA3-Enterprise Wi-Fi,
          тихие APK, обмен файлами и удалённые скриншоты.
        </div>
      </div>
    </div>
  );
}

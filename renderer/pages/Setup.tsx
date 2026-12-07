import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { errorMessage, get, post, setCsrf } from '@/lib/api'
import { runeLen } from '@/lib/format'
import type { Me } from '@/lib/types'
import { AuthField, AuthFrame, AuthInput, AuthLoading, AuthSubmit } from './Login'

function PasswordStep({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const short = pw.length > 0 && runeLen(pw) < 12
  const mismatch = pw2.length > 0 && pw !== pw2
  const submit = async () => {
    setBusy(true)
    try {
      await post('/auth/setup', { username: username.trim(), password: pw })
      const me = await get<Me>('/auth/me')
      setCsrf(me.csrf_token)
      onDone()
    } catch (e) {
      toast.error(errorMessage(e), {
        className: 'auth-toast',
        icon: <span className="auth-toast-dot" aria-hidden="true" />,
      })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="auth-form setup" data-route="setup" data-testid="auth-form" role="form" aria-labelledby="auth-title">
      <p className="auth-kicker">首次使用</p>
      <h1 className="auth-title" id="auth-title">设置登录账号</h1>
      <p className="auth-subtitle">
        只需创建用户名和密码。其余配置在登录后完成，<br />
        可随时跳过或后补。
      </p>
      <div className="auth-fields">
        <AuthField id="setup-username" label="用户名">
          <AuthInput id="setup-username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
        </AuthField>
        <AuthField
          id="setup-password"
          label="登录密码"
          hint={short ? undefined : '至少 12 位。忘记密码需联系部署管理员在服务器上执行重置命令。'}
          error={short ? '密码至少需要 12 位' : undefined}
        >
          <AuthInput
            id="setup-password"
            type="password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            autoComplete="new-password"
            invalid={short}
            aria-invalid={short || undefined}
            aria-describedby={short ? 'setup-password-error' : 'setup-password-hint'}
          />
        </AuthField>
        <AuthField
          id="setup-password2"
          label="再输入一次"
          error={mismatch ? '两次输入不一致' : undefined}
        >
          <AuthInput
            id="setup-password2"
            type="password"
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
            autoComplete="new-password"
            invalid={mismatch}
            aria-invalid={mismatch || undefined}
            aria-describedby={mismatch ? 'setup-password2-error' : undefined}
          />
        </AuthField>
        <AuthSubmit
          label="创建账号并进入"
          busy={busy}
          disabled={!username.trim() || runeLen(pw) < 12 || pw !== pw2}
          type="button"
          onClick={submit}
        />
        <p className="auth-setup-note">
          平台账号、公众号凭证、定位档案、风格样本和模型，<br />
          登录后在设置与账号档案中配置。
        </p>
      </div>
    </div>
  )
}

export default function Setup() {
  const nav = useNavigate()
  const qc = useQueryClient()
  // 首次初始化成功后不能再让“已登录用户访问 /setup”的兜底跳转抢先回首页。
  const setupDone = useRef(false)
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => get<{ needs_setup: boolean }>('/auth/status') })
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => get<Me>('/auth/me'),
    retry: false,
    enabled: status.data?.needs_setup === false,
  })

  useEffect(() => {
    if (setupDone.current) return
    if (status.data?.needs_setup === false) {
      if (me.isError) nav('/login', { replace: true })
      else if (me.data) nav('/', { replace: true })
    }
  }, [status.data, me.data, me.isError, nav])

  if (status.isLoading || (status.data?.needs_setup === false && me.isLoading)) {
    return <AuthFrame bare><AuthLoading /></AuthFrame>
  }

  return (
    <AuthFrame>
      <PasswordStep onDone={async () => {
        setupDone.current = true
        // setup 成功后 status 仍是旧缓存；先同步翻成 false，避免 Authed 把
        // /settings/accounts 当成未初始化页面再改道 /setup。
        qc.setQueryData<{ needs_setup: boolean }>(['auth-status'], (old) => (old ? { ...old, needs_setup: false } : { needs_setup: false }))
        await qc.invalidateQueries()
        nav('/settings/accounts?new=1', { replace: true })
      }} />
    </AuthFrame>
  )
}

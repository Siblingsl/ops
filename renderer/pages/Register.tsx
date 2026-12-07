import { useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError, post } from '@/lib/api'
import { AuthError, AuthField, AuthFrame, AuthInput, AuthSubmit } from './Login'

export default function Register() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [invite, setInvite] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const nav = useNavigate()
  const qc = useQueryClient()

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await post('/auth/register', {
        username,
        password,
        invite_code: invite.trim() || undefined,
      })
      await qc.invalidateQueries()
      nav('/settings/accounts?new=1', { replace: true })
    } catch (err) {
      setError(err as ApiError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthFrame>
      <form onSubmit={submit} className="auth-form" data-route="register" data-testid="auth-form" noValidate>
        <h1 className="auth-title" id="auth-title">注册</h1>
        <p className="auth-subtitle">
          创建账号后会自动创建你的工作区。<br />
          有邀请码可一并填入。
        </p>
        <div className="auth-fields">
          <AuthField id="register-username" label="用户名">
            <AuthInput id="register-username" autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
          </AuthField>
          <AuthField id="register-password" label="密码（至少 12 位）">
            <AuthInput id="register-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </AuthField>
          <AuthField id="register-invite" label="邀请码（可选）">
            <AuthInput id="register-invite" mono value={invite} onChange={(e) => setInvite(e.target.value.toUpperCase())} placeholder="加入他人工作区" />
          </AuthField>
          <AuthError error={error} />
          <AuthSubmit label="创建账号" busy={busy} disabled={!username || password.length < 12} />
          <p className="auth-switch">
            已有账号？ <Link to="/login" className="auth-link">去登录</Link>
          </p>
        </div>
      </form>
    </AuthFrame>
  )
}

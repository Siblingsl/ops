import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError, get, post } from '@/lib/api'

/**
 * A01 认证页视觉底座。
 *
 * 设计稿把 38px 桌面标题栏画在 auth-window 内；生产环境这层由 main.tsx 的
 * DesktopTitlebar 统一渲染，所以这里只复刻标题栏以下的主体，避免出现双层标题栏。
 * 样式留在页面模块内，不改全局 Token/CSS，也不影响 Studio 内的页面。
 */
const authCss = `
.auth-stage {
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 16px 18px 24px;
  background: var(--auth-canvas);
}

.auth-window {
  /* G1：认证页私有 Token 优先映射全局 --ops-*（P0 已在 :root 共享），
     定义行内置基线回退，浏览器形态（无 data-presentation）下输入框/底色/边框仍可见。 */
  --auth-canvas: var(--ops-canvas, #F8FAFD);
  --auth-surface: var(--ops-surface, #FFFFFF);
  --auth-subtle: var(--ops-subtle, #F0F3F9);
  --auth-text: var(--ops-text, #141A26);
  --auth-muted: var(--ops-muted, #525E73);
  --auth-border: var(--ops-border, #E2E7F0);
  --auth-border-strong: #CBD3E1;
  --auth-accent: var(--ops-accent, #265CE8);
  --auth-accent-soft: var(--ops-accent-soft, #EBF1FD);
  --auth-accent-ink: var(--ops-accent-ink, #1C49BF);
  --auth-primary: var(--ops-primary, #182238);
  --auth-primary-hover: var(--ops-primary-hover, #24324E);
  --auth-on-strong: var(--ops-on-strong, #FFFFFF);
  --auth-success: var(--ops-success, #1E9162);
  --auth-confirm: var(--ops-confirm, #C5791E);
  --auth-confirm-soft: var(--ops-confirm-soft, #FDF3E6);
  --auth-danger: var(--ops-danger, #D94B62);
  --auth-danger-soft: var(--ops-danger-soft, #FCECEF);
  --auth-font-sans: var(--font-sans, 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Segoe UI', system-ui, sans-serif);
  --auth-font-mono: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  --auth-soft-text: #626E81;
  --auth-danger-text: #B23A50;
  --auth-danger-border: rgb(217 75 98 / 0.28);
  /* 页面私有品牌深调：小红书红压深到白底可读，不直接用品牌原色。 */
  --auth-xhs: #C8233C;
  --auth-shadow-card: 0 0 0 1px rgb(15 23 42 / 0.045), 0 2px 6px -1px rgb(15 23 42 / 0.035), 0 8px 20px rgb(15 23 42 / 0.04);
  --auth-shadow-pop: 0 0 0 1px rgb(15 23 42 / 0.08), 0 16px 36px rgb(15 23 42 / 0.14);
  --auth-shadow-shell: 0 0 0 1px rgb(15 23 42 / 0.07), 0 18px 44px rgb(15 23 42 / 0.10);
  /* C5：左栏统一中性面，不再使用蓝色 radial/linear 渐变。 */
  --auth-aside-bg: var(--auth-subtle);
  --auth-main-pad: 44px 24px;
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  border-radius: 16px;
  background: var(--auth-surface);
  box-shadow: var(--auth-shadow-shell);
  color: var(--auth-text);
  font-family: var(--auth-font-sans);
  transition: max-width 180ms ease, background-color 180ms ease;
}

html[data-palette='atelier'] .auth-window {
  --auth-soft-text: #71685F;
  --auth-aside-bg: #F4EEE5;
  --auth-shadow-card: 0 0 0 1px rgb(48 40 30 / 0.05), 0 2px 6px -1px rgb(48 40 30 / 0.035), 0 8px 20px rgb(48 40 30 / 0.04);
  --auth-shadow-pop: 0 0 0 1px rgb(48 40 30 / 0.08), 0 16px 36px rgb(48 40 30 / 0.14);
}

/* 浏览器形态（无 data-presentation）深色模式下 :root 只有浅色 token，
   在认证窗内用 --auth-* 别名局部补齐蓝色盘深色值，保证输入框/底色/边框仍有完整对比。 */
html[data-theme='dark'] .auth-window {
  --auth-soft-text: #8895AC;
  --auth-danger-text: #E46B7E;
  --auth-danger-border: rgb(228 107 126 / 0.28);
  --auth-xhs: #F28B9B;
  --auth-canvas: #121620;
  --auth-surface: #191F2D;
  --auth-subtle: #0E121B;
  --auth-text: #EFF3FA;
  --auth-muted: #9AA6BD;
  --auth-border: #273144;
  --auth-border-strong: #3A4760;
  --auth-accent: #6DA2FF;
  --auth-accent-soft: #1E2D4A;
  --auth-accent-ink: #6DA2FF;
  --auth-primary: #3568D4;
  --auth-primary-hover: #437AE8;
  --auth-on-strong: #FFFFFF;
  --auth-success: #44B484;
  --auth-confirm: #E29B47;
  --auth-confirm-soft: #332515;
  --auth-danger: #E46B7E;
  --auth-danger-soft: #351A22;
  --auth-aside-bg: var(--auth-subtle);
  --auth-shadow-card: 0 0 0 1px rgb(255 255 255 / 0.08);
  --auth-shadow-pop: 0 0 0 1px rgb(255 255 255 / 0.12), 0 18px 40px rgb(0 0 0 / 0.65);
  --auth-shadow-shell: 0 0 0 1px rgb(255 255 255 / 0.10), 0 20px 50px rgb(0 0 0 / 0.60);
}

.auth-window *, .auth-window *::before, .auth-window *::after { box-sizing: border-box; }

.auth-body {
  display: flex;
  flex: 1;
  min-height: 0;
  background: var(--auth-surface);
}

.auth-aside {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  width: 46%;
  flex: 0 0 46%;
  overflow: hidden;
  padding: 48px;
  border-right: 1px solid var(--auth-border);
  background: var(--auth-aside-bg);
  color: var(--auth-text);
}

.auth-aside::after {
  content: "";
  position: absolute;
  left: 48px;
  right: 48px;
  bottom: 96px;
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--auth-border) 18%, var(--auth-border) 82%, transparent);
  opacity: 0.72;
  pointer-events: none;
}

.auth-brand {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 11px;
}

.auth-brand-mark {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  border-radius: 12px;
  background: var(--auth-primary);
  color: var(--auth-on-strong);
  box-shadow: 0 4px 14px rgb(15 23 42 / 0.14);
}

.auth-brand-mark svg { width: 22px; height: 22px; }

.auth-brand-name {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0;
}

.auth-pitch {
  position: relative;
  z-index: 1;
  max-width: 430px;
  margin: 28px 0;
}

.auth-quote {
  margin: 0;
  font-size: 28px;
  line-height: 1.25;
  font-weight: 600;
  letter-spacing: 0;
  color: var(--auth-text);
}

.auth-quote em {
  display: inline-block;
  font-style: normal;
  color: var(--auth-accent-ink);
}

.auth-desc {
  max-width: 390px;
  margin: 20px 0 0;
  font-size: 14px;
  line-height: 1.75;
  color: var(--auth-muted);
  text-wrap: pretty;
}

.auth-platforms {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 16px;
  color: var(--auth-soft-text);
  font-size: 12px;
}

.auth-platforms span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.auth-platform-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 999px;
}

.auth-platform-dot.wechat { background: var(--auth-success); }
.auth-platform-dot.xhs { background: var(--auth-xhs); }

.auth-platforms .official {
  margin-left: 2px;
  padding-left: 14px;
  border-left: 1px solid var(--auth-border);
}

.auth-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--auth-main-pad);
  overflow-y: auto;
  background: var(--auth-surface);
}

/* 全局壳层给 #root > div > div > main 加了 30px 底边距；认证页是整幅双栏，
   必须用同源选择器把四边内边距还原成设计值。 */
#root .auth-window .auth-main { padding: var(--auth-main-pad); }

.auth-form {
  width: 100%;
  max-width: 360px;
  animation: auth-enter 180ms ease both;
}

.auth-form.setup { max-width: 400px; }

@keyframes auth-enter {
  from { opacity: 0; transform: translateY(5px); }
  to { opacity: 1; transform: none; }
}

.auth-title {
  margin: 0;
  font-size: 28px;
  line-height: 1.25;
  font-weight: 600;
  letter-spacing: 0;
  color: var(--auth-text);
}

.auth-form.setup .auth-title {
  margin-bottom: 8px;
  font-size: 28px;
}

.auth-kicker {
  margin: 0 0 6px;
  color: var(--auth-accent-ink);
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0;
}

.auth-subtitle {
  margin: 6px 0 0;
  color: var(--auth-muted);
  font-size: 14px;
  line-height: 1.65;
  text-wrap: pretty;
}

.auth-form.setup .auth-subtitle { margin-bottom: 24px; }

.auth-fields {
  display: grid;
  gap: 16px;
  margin-top: 32px;
}

.auth-field { display: block; }

.auth-field .field-label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
  color: var(--auth-text);
  font-size: 13px;
  font-weight: 500;
}

.auth-input {
  width: 100%;
  height: 40px;
  padding: 0 12px;
  border: 1px solid var(--auth-border);
  border-radius: 8px;
  background: var(--auth-surface);
  color: var(--auth-text);
  font-family: inherit;
  font-size: 14px;
  outline: none;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

/* 浏览器形态无全局 token 时仍保证输入框边框与底色可见。 */
.auth-input:hover { border-color: var(--auth-border-strong); }

.auth-form.setup .auth-input { height: 36px; }

.auth-input.mono {
  font-family: var(--auth-font-mono);
  font-size: 13px;
  letter-spacing: 0;
}

.auth-input::placeholder { color: var(--auth-soft-text); }

#root .auth-window .auth-input:focus,
#root .auth-window .auth-input:focus-visible {
  outline: none;
  border-color: var(--auth-accent);
  box-shadow: 0 0 0 3px var(--auth-accent-soft);
}

#root .auth-window .auth-input.invalid,
#root .auth-window .auth-input.invalid:focus,
#root .auth-window .auth-input.invalid:focus-visible {
  outline: none;
  border-color: var(--auth-confirm);
  box-shadow: 0 0 0 3px var(--auth-confirm-soft);
}

.auth-field .field-hint,
.auth-field .field-error {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.55;
}

.auth-field .field-hint { color: var(--auth-soft-text); }
.auth-field .field-error { color: var(--auth-danger-text); }

.auth-notice {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin: 0;
  padding: 11px 14px;
  border: 1px solid var(--auth-danger-border);
  border-radius: 12px;
  background: var(--auth-danger-soft);
  color: var(--auth-danger-text);
  font-size: 12px;
  line-height: 1.6;
}

.auth-notice > div { min-width: 0; flex: 1; }

.auth-reset-command {
  margin-top: 7px;
  color: var(--auth-text);
  font-size: 12px;
  line-height: 1.6;
}

.auth-notice code {
  display: inline-block;
  margin: 0 2px;
  padding: 1px 5px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--auth-surface) 78%, transparent);
  color: var(--auth-text);
  font-family: var(--auth-font-mono);
  font-size: 12px;
  white-space: nowrap;
}

.auth-submit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 44px;
  margin-top: 4px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--auth-primary);
  color: var(--auth-on-strong);
  font-family: inherit;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 6px 16px rgb(24 34 56 / 0.13);
  transition: transform 120ms ease, background-color 140ms ease, opacity 140ms ease;
}

.auth-submit:hover:not(:disabled) { background: var(--auth-primary-hover); }
.auth-submit:active:not(:disabled) { transform: scale(0.985); }
.auth-submit:focus-visible { outline: 2px solid var(--auth-accent); outline-offset: 2px; }
.auth-submit:disabled { opacity: 0.45; cursor: not-allowed; }

.auth-submit.is-busy:disabled {
  opacity: 0.86;
  cursor: progress;
  box-shadow: none;
}

.auth-spinner {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  border: 2px solid rgb(255 255 255 / 0.36);
  border-top-color: var(--auth-on-strong);
  border-radius: 999px;
  animation: auth-spin 0.8s linear infinite;
}

@keyframes auth-spin { to { transform: rotate(360deg); } }

.auth-switch {
  margin: 0;
  color: var(--auth-muted);
  font-size: 14px;
  line-height: 1.6;
  text-align: center;
}

.auth-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--auth-accent-ink);
  font-family: inherit;
  font-size: inherit;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.auth-link:hover { text-decoration: underline; }

.auth-footnote {
  margin: 0;
  color: var(--auth-soft-text);
  font-size: 12px;
  line-height: 1.65;
  text-align: center;
}

.auth-setup-note {
  margin: 4px 0 0;
  color: var(--auth-soft-text);
  font-size: 12px;
  line-height: 1.7;
  text-align: center;
  text-wrap: pretty;
}

.auth-loading {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 20px;
  background: var(--auth-canvas);
}

.auth-loading-card {
  width: 344px;
  max-width: 100%;
  padding: 28px 30px;
  border: 1px solid var(--auth-border);
  border-radius: 16px;
  background: var(--auth-surface);
  box-shadow: var(--auth-shadow-card);
  text-align: center;
}

.auth-loading-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.auth-loading-mark {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: var(--auth-primary);
  color: var(--auth-on-strong);
  box-shadow: 0 4px 14px rgb(15 23 42 / 0.14);
}

.auth-loading-mark svg { width: 23px; height: 23px; }

.auth-loading-name {
  color: var(--auth-text);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0;
}

.auth-loading-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 18px;
  padding-top: 18px;
  border-top: 1px solid var(--auth-border);
}

.auth-loading-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--auth-border);
  border-top-color: var(--auth-accent);
  border-radius: 999px;
  animation: auth-spin 0.8s linear infinite;
}

.auth-loading-text {
  color: var(--auth-muted);
  font-size: 13px;
  line-height: 1.6;
}

.auth-loading-note {
  margin: 12px 0 0;
  color: var(--auth-soft-text);
  font-size: 12px;
  line-height: 1.7;
  text-wrap: pretty;
}

/* sonner 的容器在 #root 之外；A01 挂载期间把认证页 toast 调成设计稿尺寸与底部间距。 */
[data-sonner-toaster][data-y-position='bottom'] {
  --offset-bottom: 48px !important;
  --width: 400px !important;
}

.auth-toast-dot {
  display: block;
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--auth-danger);
}

[data-sonner-toast].auth-toast {
  padding: 12px 14px !important;
  border: 1px solid var(--auth-border) !important;
  border-radius: 12px !important;
  background: var(--auth-surface) !important;
  color: var(--auth-text) !important;
  box-shadow: var(--auth-shadow-pop) !important;
  font-size: 13px !important;
  line-height: 1.5 !important;
}

[data-sonner-toast].auth-toast [data-title] { font-weight: 500 !important; }
[data-sonner-toast].auth-toast [data-close-button] { display: none; }

@media (max-width: 1199px) {
  .auth-aside { padding: 38px; }
  .auth-aside::after { left: 38px; right: 38px; }
  .auth-quote { font-size: 28px; }
  .auth-desc { font-size: 14px; }
}

@media (max-width: 1023px) {
  .auth-aside { display: none; }
  .auth-window { max-width: 960px; margin-left: auto; margin-right: auto; --auth-main-pad: 40px 24px; }
}

@media (max-width: 720px) {
  [data-sonner-toaster][data-y-position='bottom'] { --offset-bottom: 24px !important; }
  .auth-stage { padding: 0; }
  .auth-window {
    border-radius: 0;
    box-shadow: none;
    --auth-main-pad: 32px 20px;
  }
  .auth-title { font-size: 28px; }
  .auth-fields { margin-top: 26px; }
}

html[data-theme='dark'] .auth-submit { box-shadow: 0 6px 18px rgb(0 0 0 / 0.26); }
html[data-palette='atelier'] .auth-submit { box-shadow: 0 6px 16px rgb(48 40 30 / 0.15); }

@media (prefers-reduced-motion: reduce) {
  .auth-form { animation: none; }
  .auth-spinner, .auth-loading-spinner { animation-duration: 1.8s; }
  .auth-toast { animation: none !important; }
}
`

function AuthStyles() {
  return <style>{authCss}</style>
}

function BrandGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 5.5h15v10h-8L7 19v-3.5H4.5z" />
      <path d="M8 9h8M8 12h4.5" />
    </svg>
  )
}

export function AuthField({ id, label, hint, error, children }: {
  id: string
  label: string
  hint?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className="auth-field">
      <label className="field-label" htmlFor={id}>{label}</label>
      {children}
      {error ? <p className="field-error" id={`${id}-error`}>{error}</p> : hint ? <p className="field-hint" id={`${id}-hint`}>{hint}</p> : null}
    </div>
  )
}

export function AuthInput({ invalid, mono, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & {
  invalid?: boolean
  mono?: boolean
}) {
  return <input className={['auth-input', mono ? 'mono' : '', invalid ? 'invalid' : '', className].filter(Boolean).join(' ')} {...rest} />
}

export function AuthError({ error }: { error: ApiError | null }) {
  if (!error) return null
  return (
    <div className="auth-notice" role="alert" data-testid="auth-error">
      <div>
        <span data-testid="auth-error-message">{error.message}</span>
        {error.code === 'login_locked' && (
          <div className="auth-reset-command">
            在服务器上执行 <code>ops reset-password &lt;用户名&gt;</code> 可以重置密码。
          </div>
        )}
      </div>
    </div>
  )
}

export function AuthSubmit({ label, busy, disabled, type = 'submit', onClick }: {
  label: string
  busy: boolean
  disabled: boolean
  type?: 'submit' | 'button'
  onClick?: () => void
}) {
  return (
    <button
      type={type}
      className={`auth-submit${busy ? ' is-busy' : ''}`}
      data-testid="auth-submit"
      data-label={label}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={onClick}
    >
      {busy && <span className="auth-spinner" aria-hidden="true" />}
      <span className="auth-submit-label">{label}</span>
    </button>
  )
}

export function AuthLoading() {
  return (
    <div className="auth-loading" data-testid="auth-loading" role="status">
      <div className="auth-loading-card">
        <div className="auth-loading-brand">
          <span className="auth-loading-mark"><BrandGlyph /></span>
          <span className="auth-loading-name">内容运营助手</span>
        </div>
        <div className="auth-loading-status">
          <span className="auth-loading-spinner" aria-hidden="true" />
          <span className="auth-loading-text">正在检查初始化状态…</span>
        </div>
        <p className="auth-loading-note">首次启动只会出现一次；已设置账号将直接进入登录。</p>
      </div>
    </div>
  )
}

export function AuthFrame({ children, aside, bare = false }: { children: ReactNode; aside?: ReactNode; bare?: boolean }) {
  return (
    <div className="auth-stage" data-testid="desktop-auth-page">
      <div className="auth-window" id="auth-window" data-testid="auth-window">
        <AuthStyles />
        {bare ? children : (
          <div className="auth-body">
            <aside className="auth-aside" data-testid="auth-aside" aria-label="内容运营助手品牌介绍">
              <div className="auth-brand" data-testid="auth-brand">
                <span className="auth-brand-mark"><BrandGlyph /></span>
                <span className="auth-brand-name">内容运营助手</span>
              </div>
              <div className="auth-pitch">
                <p className="auth-quote">
                  观点是你的，<br />
                  <em>文字一起打磨。</em>
                </p>
                <p className="auth-desc">
                  从选题、起稿到两个平台的改写与发布前检查，<br />
                  AI 只做辅助。每一个关键决定——观点、大纲、<br />
                  检查确认、推送和发布——都由你来按下。
                </p>
                {aside}
              </div>
              <div className="auth-platforms" data-testid="auth-platforms">
                <span><i className="auth-platform-dot wechat" />公众号</span>
                <span><i className="auth-platform-dot xhs" />小红书</span>
                <span className="official">只使用官方接口</span>
              </div>
            </aside>
            <main className="auth-main" data-testid="auth-main">{children}</main>
          </div>
        )}
      </div>
    </div>
  )
}

export default function Login() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [invite, setInvite] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const nav = useNavigate()
  const [params] = useSearchParams()
  const qc = useQueryClient()

  useEffect(() => {
    get<{ needs_setup: boolean }>('/auth/status').then((s) => s.needs_setup && nav('/setup', { replace: true })).catch(() => undefined)
  }, [nav])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await post('/auth/login', {
        username,
        password,
        invite_code: invite.trim() || undefined,
      })
      await qc.invalidateQueries()
      // 登录回跳只接受站内绝对路径：拒绝协议相对（//）、反斜杠开头等外链形态，
      // 在应用层堵住 react-router <7.18 开放重定向（CVE-2025-68470 bypass）的可达路径。
      const rawNext = params.get('next') || '/'
      const next = rawNext.startsWith('/') && !rawNext.startsWith('//') && !rawNext.startsWith('\\') ? rawNext : '/'
      nav(next, { replace: true })
    } catch (err) {
      setError(err as ApiError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthFrame>
      <form onSubmit={submit} className="auth-form" data-route="login" data-testid="auth-form" noValidate>
        <h1 className="auth-title" id="auth-title">登录</h1>
        <p className="auth-subtitle">欢迎回来，继续今天的写作。</p>
        <div className="auth-fields">
          <AuthField id="login-username" label="用户名">
            <AuthInput id="login-username" autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
          </AuthField>
          <AuthField id="login-password" label="密码">
            <AuthInput id="login-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </AuthField>
          <AuthField id="login-invite" label="邀请码（可选）">
            <AuthInput id="login-invite" mono value={invite} onChange={(e) => setInvite(e.target.value.toUpperCase())} placeholder="登录后加入工作区" />
          </AuthField>
          <AuthError error={error} />
          <AuthSubmit label="登录" busy={busy} disabled={!username || !password} />
          <p className="auth-switch">
            没有账号？ <Link to="/register" className="auth-link">注册</Link>
          </p>
          <p className="auth-footnote">忘记密码请在服务器上按用户名执行重置命令。</p>
        </div>
      </form>
    </AuthFrame>
  )
}

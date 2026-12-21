// DEV-DC02-R1（docs/45 §8.10 / §8.5）：手机文本输入浮层（设备坞与设备工作台共用）。
// 宽 260、高 40；Enter 发送、Esc 取消；IME 组合态（compositionstart..end）期间不提交；
// 上限 200 字；空串禁用发送；发送后调 onSend(text) 并关闭。
import { useEffect, useRef, useState } from 'react'
import { isDeviceASCIIOnly, isDeviceTextSubmittable } from '@/lib/device-embed'
import '@/styles/device-embed.css'

export type DeviceTextInputProps = {
  /** 发送提交（正常路径内部走 el.text()；后备方案走 deviceSendInput）。 */
  onSend: (text: string) => void
  /** 取消 / 关闭浮层。 */
  onCancel?: () => void
  disabled?: boolean
  autoFocus?: boolean
}

export function DeviceTextInput({ onSend, onCancel, disabled = false, autoFocus = false }: DeviceTextInputProps) {
  const [value, setValue] = useState('')
  const composingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  const submittable = isDeviceTextSubmittable(value, composingRef.current)
  const trimmed = value.trim()
  // E-13R UE-13-1：非 ASCII（中文/emoji/全角标点等）前置拦截，不提交并给出提示。
  const hasNonASCII = trimmed !== '' && !isDeviceASCIIOnly(trimmed)

  const submit = () => {
    if (disabled || !submittable) return
    onSend(trimmed)
    setValue('')
    onCancel?.()
  }

  const cancel = () => {
    setValue('')
    onCancel?.()
  }

  return (
    <div className="device-text-input-wrap">
      <div className="device-text-input-panel" data-testid="device-text-input">
      <input
        ref={inputRef}
        className="device-text-input-field"
        type="text"
        value={value}
        placeholder="输入要发送到手机的文本（≤200 字）；Android/iOS 仅支持 ASCII 文本，中文请人工粘贴"
        maxLength={200}
        disabled={disabled}
        onCompositionStart={() => {
          composingRef.current = true
        }}
        onCompositionEnd={() => {
          composingRef.current = false
        }}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            cancel()
            return
          }
          if (event.key === 'Enter' && !composingRef.current) {
            event.preventDefault()
            submit()
          }
        }}
      />
      <button
        type="button"
        className="device-text-cancel"
        data-testid="device-text-cancel"
        disabled={disabled}
        onClick={cancel}
      >
        取消
      </button>
      <button
        type="button"
        className="device-text-send"
        data-testid="device-text-send"
        disabled={disabled || !submittable}
        onClick={submit}
      >
        发送
      </button>
      </div>
      {hasNonASCII && (
        <span className="device-text-hint" data-testid="device-text-hint">
          仅支持 ASCII 文本；中文、emoji、全角标点请人工粘贴到手机
        </span>
      )}
    </div>
  )
}

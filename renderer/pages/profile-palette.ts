/*
 * 账号视觉 DNA / 排版自定义的默认内容色。
 * 这些值会随作品写入数据库、被用户在页面里改写，属于「内容数据」，不是 UI Token；
 * 集中在此处，避免同一组默认色散落在多个页面。
 */
export const DEFAULT_VISUAL_DNA_PALETTE = {
  primary: '#2F5D62',
  secondary: '#1565C0',
  background: '#FFFFFF',
  text: '#212121',
  muted: '#555555',
} as const

export const DEFAULT_CUSTOM_THEME_PRIMARY = DEFAULT_VISUAL_DNA_PALETTE.primary

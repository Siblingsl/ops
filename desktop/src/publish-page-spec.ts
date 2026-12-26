export type DraftStrategy = 'xhs_button' | 'button' | 'autosave' | 'channels_auto';

export interface PlatformPageSpec {
  platform: string;
  /** 锚点名称 → CSS 选择器数组（或特殊语义锚点名） */
  anchors: Record<string, string[]>;
  titleSelectors: string[];
  editorSelectors: string[];
  shortTitleSelectors?: string[]; // 视频号短标题框（若有，填写用；主标题框对回读仍为 title）
  tagInputSelectors: string[];
  tagChipsSelector: string;
  inlineTags: boolean;            // 标签是否以 #tag 形式并入正文尾部（视频号在 manifest 阶段已并入 body，故 Tags 为空不触发）
  draftStrategy: DraftStrategy;
  draftSaveTexts: string[];
  draftForbiddenButtonPattern: string; // 正则字符串：按钮文案命中则绝不点
  draftSuccessPattern: string;         // 草稿保存成功 toast / 文案正则字符串
  draftAutosaveResponseHints: string[];// autosave 策略监听的草稿写入请求 URL 片段
  editorFrameUrlPattern?: string;      // 非空时，标题/正文/草稿按钮在该 URL 子串匹配的 frame 内查找（视频号 micro/content/post/create）
  uploadAcceptKind: 'image' | 'video' | 'none';
  videoFileInputSelectors: string[];
  videoUploadDoneSelector: string;     // B站 .file-item-content-status-text；视频号等编辑器出现
  challengeSelectors: string[];
}

const BILIBILI_TITLE_SELECTORS = [
  'input[placeholder*="稿件标题"]',
  'input[placeholder*="标题"]',
  'input[name="title"]',
  '.video-title-content input',
  '.video-title input'
];

const BILIBILI_EDITOR_SELECTORS = [
  '.archive-info-editor .ql-editor',
  'textarea[placeholder*="简介"]',
  '.ql-editor[contenteditable="true"]',
  'div[contenteditable="true"][placeholder*="简介"]'
];

const BILIBILI_TAG_INPUT_SELECTORS = [
  '.tag-input-wrp input',
  'input[placeholder*="标签"]',
  'input[placeholder*="话题"]',
  'input[placeholder*="创建标签"]'
];

const BILIBILI_VIDEO_FILE_INPUT_SELECTORS = [
  '.bcc-upload input[type="file"]',
  '.bcc-upload input',
  'input[type="file"][accept*="video"]',
  'input[type="file"]'
];

const BILIBILI_ACCOUNT_SELECTORS = [
  // TP-Q04 真机校准：B 站创作中心新版顶栏为 .cc-header / .cc-header-v2__user，旧 header 类名不再存在。
  '.cc-header',
  '.cc-header-v2__user',
  '.cc-header-v2__avatar',
  '.header-right',
  '.bili-header__bar',
  '.account-info',
  "[class*='user-info']"
];

const DEFAULT_TAG_CHIPS_SELECTOR = '[class*="topic"] span, [class*="tag"] span, [data-tag]';

const TOUTIAO_TITLE_SELECTORS = [
  'textarea[placeholder*="标题"]',
  'input[placeholder*="标题"]',
  '.article-title textarea',
  '.title-input textarea',
  'textarea.byte-input__textarea'
];

const TOUTIAO_EDITOR_SELECTORS = [
  '.ProseMirror',
  'div[contenteditable="true"][data-placeholder]',
  'div.editor-content[contenteditable="true"]',
  '#ueditor_0'
];

const CHANNELS_TITLE_SELECTORS = [
  '.short-title-wrap input',
  '.form .form-item input[placeholder*="标题"]',
  'input[placeholder*="标题"]'
];

const CHANNELS_EDITOR_SELECTORS = [
  '.post-desc-box .input-editor',
  'div.input-editor[contenteditable="true"]',
  '.input-editor',
  'textarea[placeholder*="描述"]'
];

const XHS_TITLE_SELECTORS = [
  'input[placeholder*="标题"]',
  'textarea[placeholder*="标题"]',
  'input[placeholder*="填写标题"]',
  'input.d-text[type="text"]',
  'input[name="title"]',
  '.title-input input',
  '.post-title input'
];

const XHS_EDITOR_SELECTORS = [
  '.ql-editor',
  '.ProseMirror',
  'div.tiptap.ProseMirror[contenteditable="true"]',
  '[contenteditable="true"]',
  '[role="textbox"][contenteditable="true"]'
];

const XHS_TAG_INPUT_SELECTORS = [
  'input[placeholder*="话题"]',
  'input[placeholder*="标签"]',
  'input[placeholder*="添加"]'
];

const DEFAULT_CHALLENGE_SELECTORS = [
  '.geetest_panel',
  '.geetest_holder',
  '[class*="captcha"]',
  '[class*="verify"]'
];

export const PLATFORM_PAGE_SPECS: Record<string, PlatformPageSpec> = {
  xhs: {
    platform: 'xhs',
    anchors: {
      account: ['.user-info', '[class*="user-info"]'],
      'xhs-account': ['.user-info', '[class*="user-info"]'],
      title: XHS_TITLE_SELECTORS,
      'xhs-title': XHS_TITLE_SELECTORS,
      editor: XHS_EDITOR_SELECTORS,
      'xhs-editor': XHS_EDITOR_SELECTORS,
      upload: ['input[type="file"]'],
      'xhs-upload': ['input[type="file"]'],
      prefill: ['input[type="file"]']
    },
    titleSelectors: XHS_TITLE_SELECTORS,
    editorSelectors: XHS_EDITOR_SELECTORS,
    tagInputSelectors: XHS_TAG_INPUT_SELECTORS,
    tagChipsSelector: DEFAULT_TAG_CHIPS_SELECTOR,
    inlineTags: false,
    draftStrategy: 'xhs_button',
    draftSaveTexts: ['暂存离开', '保存草稿', '存草稿'],
    draftForbiddenButtonPattern: '发布|预览|定时|删除|取消',
    draftSuccessPattern: '草稿已保存|保存成功|已保存',
    draftAutosaveResponseHints: [],
    editorFrameUrlPattern: '',
    uploadAcceptKind: 'image',
    videoFileInputSelectors: ['input[type="file"]'],
    videoUploadDoneSelector: '',
    challengeSelectors: [...DEFAULT_CHALLENGE_SELECTORS]
  },
  toutiao: {
    platform: 'toutiao',
    anchors: {
      account: ['.header-right', '.account-info', "[class*='user-info']"],
      'toutiao-account': ['.header-right', '.account-info', "[class*='user-info']"],
      title: TOUTIAO_TITLE_SELECTORS,
      'toutiao-title': TOUTIAO_TITLE_SELECTORS,
      editor: TOUTIAO_EDITOR_SELECTORS,
      'toutiao-editor': TOUTIAO_EDITOR_SELECTORS,
      upload: ['.syl-toolbar-tool.image', 'input[type="file"]'],
      'toutiao-upload': ['.syl-toolbar-tool.image', 'input[type="file"]'],
      prefill: TOUTIAO_TITLE_SELECTORS
    },
    titleSelectors: TOUTIAO_TITLE_SELECTORS,
    editorSelectors: TOUTIAO_EDITOR_SELECTORS,
    tagInputSelectors: [],
    tagChipsSelector: DEFAULT_TAG_CHIPS_SELECTOR,
    inlineTags: false,
    draftStrategy: 'autosave',
    draftSaveTexts: [],
    draftForbiddenButtonPattern: '发布|预览|定时|删除|取消',
    draftSuccessPattern: '草稿已保存|已自动保存|已保存到草稿',
    // 2026-12-25 TP-Q02 真机实测（诊断 Chrome 抓包）：头条编辑后自动保存请求为
    // POST https://mp.toutiao.com/mp/agw/article/publish?source=mp&type=article&aid=1231…，
    // 响应 200 且页面底部由「草稿保存中…」转为「草稿已保存」。
    // 注意不能保留宽泛的 'draft' 片段：页面后台草稿轮询/其它 draft 请求会误触发“已保存”，
    // 导致 OPS 过早关闭 Chrome，真正的自动保存请求来不及落库（真机复验草稿箱为空）。
    draftAutosaveResponseHints: ['article/save', '/mp/agw/article/publish'],
    editorFrameUrlPattern: '',
    uploadAcceptKind: 'image',
    videoFileInputSelectors: [],
    videoUploadDoneSelector: '',
    challengeSelectors: [
      '.captcha-verify-container',
      '#captcha_container',
      '[class*="captcha"]',
      '[class*="verify"]'
    ]
  },
  bilibili: {
    platform: 'bilibili',
    anchors: {
      account: BILIBILI_ACCOUNT_SELECTORS,
      'bilibili-account': BILIBILI_ACCOUNT_SELECTORS,
      title: BILIBILI_TITLE_SELECTORS,
      'bilibili-title': BILIBILI_TITLE_SELECTORS,
      editor: BILIBILI_EDITOR_SELECTORS,
      'bilibili-editor': BILIBILI_EDITOR_SELECTORS,
      upload: BILIBILI_VIDEO_FILE_INPUT_SELECTORS,
      'bilibili-upload': BILIBILI_VIDEO_FILE_INPUT_SELECTORS,
      prefill: ['input[type="file"]']
    },
    titleSelectors: BILIBILI_TITLE_SELECTORS,
    editorSelectors: BILIBILI_EDITOR_SELECTORS,
    tagInputSelectors: BILIBILI_TAG_INPUT_SELECTORS,
    // TP-Q04 真机校准：B 站已选标签芯片在 #tag-container .tag-pre-wrp 内；宽泛 tag/topic 选择器会误把推荐话题当芯片。
    tagChipsSelector: '.tag-container .label-item-v2-container',
    inlineTags: false,
    draftStrategy: 'button',
    draftSaveTexts: ['存草稿', '保存草稿', '存为草稿'],
    draftForbiddenButtonPattern: '发表|发布|投稿|预览|定时|删除|取消',
    draftSuccessPattern: '草稿保存成功|保存成功|已保存',
    draftAutosaveResponseHints: [],
    editorFrameUrlPattern: '',
    uploadAcceptKind: 'video',
    videoFileInputSelectors: BILIBILI_VIDEO_FILE_INPUT_SELECTORS,
    videoUploadDoneSelector: '.file-item-content-status-text',
    // TP-Q04 真机校准：正常上传页的 <body> 自带 risk-captcha-adapt-pc 布局类，不能用 [class*="captcha"] 宽泛匹配；
    // 改为 Geetest 面板/验证浮层与 iframe 的精确选择器，避免把正常页面误判为风控弹窗。
    challengeSelectors: [
      '.geetest_panel',
      '.geetest_holder',
      '.geetest_panel_next',
      '#geetest-wrap',
      '[class*="captcha-modal"]',
      '[class*="captcha-popup"]',
      '[class*="captcha-dialog"]',
      '[id*="captcha-container"]',
      'iframe[src*="captcha"]',
      'iframe[src*="geetest"]'
    ]
  },
  wechat_channels: {
    platform: 'wechat_channels',
    anchors: {
      account: ['.finder-info .finder-nickname', '.finder-nickname', '.finder-ui-desktop-menu'],
      'channels-account': ['.finder-info .finder-nickname', '.finder-nickname', '.finder-ui-desktop-menu'],
      title: CHANNELS_TITLE_SELECTORS,
      'channels-title': CHANNELS_TITLE_SELECTORS,
      editor: CHANNELS_EDITOR_SELECTORS,
      'channels-editor': CHANNELS_EDITOR_SELECTORS,
      upload: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
      'channels-upload': ['input[type="file"][accept*="video"]', 'input[type="file"]'],
      prefill: ['input[type="file"]']
    },
    titleSelectors: CHANNELS_TITLE_SELECTORS,
    editorSelectors: CHANNELS_EDITOR_SELECTORS,
    shortTitleSelectors: [...CHANNELS_TITLE_SELECTORS],
    tagInputSelectors: [],
    tagChipsSelector: '',
    inlineTags: false,
    draftStrategy: 'channels_auto',
    draftSaveTexts: ['存为草稿', '保存草稿', '存草稿'],
    draftForbiddenButtonPattern: '发表|发布|投稿|预览|删除|取消|定时',
    draftSuccessPattern: '草稿保存成功|草稿已保存|已保存',
    draftAutosaveResponseHints: [],
    editorFrameUrlPattern: 'micro/content/post/create',
    uploadAcceptKind: 'video',
    videoFileInputSelectors: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
    videoUploadDoneSelector: '.post-desc-box .input-editor, div.input-editor',
    challengeSelectors: [
      '[class*="captcha"]',
      '[id*="captcha"]',
      'iframe[src*="captcha"]',
      'iframe[src*="verify"]'
    ]
  }
};

export function getPlatformPageSpec(platform: string): PlatformPageSpec | null {
  if (!Object.prototype.hasOwnProperty.call(PLATFORM_PAGE_SPECS, platform)) return null;
  return PLATFORM_PAGE_SPECS[platform] ?? null;
}

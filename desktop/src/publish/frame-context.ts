// 多 Frame / OOPIF 上下文执行器（docs/48 §9.3）。
// 纯模块：只依赖结构化 CDP client 接口，不 import Electron 或 platform-worker 运行时单例。
//
// 隔离红线（desktop/test/isolation.test.cjs B-04.4）：绝不开启运行时 / 控制台 / 调试器
// 等页面可感知的 CDP 域。视频号微前端把真实 DOM
// 放在同源 iframe 里，isolated world 会停留在空文档，因此同源 iframe 改为从主 frame
// 的 Runtime.evaluate 直接进入 iframe 主世界（contentWindow.eval）执行表达式。

export interface ResolvedContext {
  sessionId?: string;   // OOPIF 独立 target session；主 frame / 同源 iframe 为 undefined（沿用 CDP 客户端默认 page session）
  contextId?: number;   // 兼容旧调用：显式 executionContextId（当前同源路径不再创建 isolated world）
  sameOriginFramePattern?: string; // 同源 iframe：按 URL 子串定位并在其主世界执行
}

export interface FrameTreeNode {
  frame?: { id?: string; url?: string };
  childFrames?: FrameTreeNode[];
}

/** 最小结构化 CDP client 接口，与 platform-worker.ts 的 CDPPageClient / CDPClient 结构兼容。 */
export interface FrameContextCDPClient {
  request: (
    method: string,
    params?: unknown,
    timeoutMs?: number,
    sessionId?: string | null
  ) => Promise<unknown>;
  onEvent?: (listener: (method: string, params: unknown, sessionId?: string) => void) => () => void;
}

/**
 * 把表达式包进主 frame 脚本：递归查找 URL 含 pattern 的同源 iframe，
 * 用 iframe.contentWindow.eval 在该 frame 主世界执行。
 * 仅同源 iframe 可访问 contentDocument/location；跨域 iframe 会走 OOPIF session 路径。
 */
function wrapSameOriginFrameExpression(pattern: string, expression: string): string {
  return `(() => {
  const pattern = ${JSON.stringify(pattern)};
  const find = (doc) => {
    if (!doc) return null;
    for (const frame of doc.querySelectorAll('iframe')) {
      try {
        const href = frame.contentWindow && frame.contentWindow.location ? String(frame.contentWindow.location.href || '') : '';
        if (href.includes(pattern)) return frame;
        const nested = find(frame.contentDocument);
        if (nested) return nested;
      } catch {
        // 跨域或不可访问的子帧跳过。
      }
    }
    return null;
  };
  const frame = find(document);
  if (!frame || !frame.contentWindow) throw new Error('frame_not_found');
  return frame.contentWindow.eval(${JSON.stringify(expression)});
})()`;
}

interface EvaluateResult<T> {
  result?: { value?: T; objectId?: string; description?: string };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
}

function evaluateExpressionFor(cdp: FrameContextCDPClient, ctx: ResolvedContext, expression: string): string {
  return ctx.sameOriginFramePattern
    ? wrapSameOriginFrameExpression(ctx.sameOriginFramePattern, expression)
    : expression;
}

/**
 * 按 frameUrlPattern 子串解析目标 frame 的执行上下文。
 * - 空 pattern 返回 {}（主 frame 默认上下文）。
 * - 优先匹配 OOPIF target（type === 'iframe'）并 attach 返回 { sessionId }。
 * - 非 OOPIF 时遍历 Page.getFrameTree 递归匹配非根 frame，返回 { sameOriginFramePattern }：
 *   不创建 isolated world（视频号同源 iframe 的 isolated world 会读到空文档），
 *   由 evaluateInContext 在主 frame 脚本里进入该 iframe 主世界执行。
 * - 两步都失败返回 null（调用方据此 sleep 后重试）。
 * 注意：frame 可能因上传转码等重载而失效（Execution context destroyed），调用方每轮重试必须重新调用本函数，
 * 不要在循环外缓存 sessionId/pattern；sessionId 保持 undefined 以沿用 CDP 客户端默认 page session
 * （传 null 会被 platform-worker 当作显式 sessionOverride=null，发到错误层级）。
 */
export async function resolveFrameContext(
  cdp: FrameContextCDPClient,
  frameUrlPattern: string
): Promise<ResolvedContext | null> {
  // frameUrlPattern 为空表示主 frame 默认上下文
  if (!frameUrlPattern) return {};
  // 1. OOPIF（跨进程 iframe，例如视频号 /micro/content/post/create）：Target.getTargets 里是 type === 'iframe' 的独立 target
  const targets = await cdp.request('Target.getTargets') as {
    targetInfos?: Array<{ targetId: string; type: string; url?: string }>;
  };
  const oopif = (targets.targetInfos ?? []).find(
    (t) => t.type === 'iframe' && typeof t.url === 'string' && t.url.includes(frameUrlPattern)
  );
  if (oopif) {
    const attached = await cdp.request('Target.attachToTarget', { targetId: oopif.targetId, flatten: true }) as { sessionId?: string };
    if (attached.sessionId) {
      // 在 OOPIF session 默认执行上下文（iframe 页面 main world）执行，无需 contextId
      return { sessionId: attached.sessionId };
    }
  }
  // 2. 回退：同源 iframe（非独立 OOPIF target）：递归遍历 Page.getFrameTree 所有后代节点的 childFrames，排除主 frame
  const tree = await cdp.request('Page.getFrameTree') as { frameTree?: FrameTreeNode };
  const rootFrameId = tree.frameTree?.frame?.id;
  const frames: Array<{ id?: string; url?: string }> = [];
  const walk = (node?: FrameTreeNode): void => {
    if (!node) return;
    if (node.frame) frames.push(node.frame);
    for (const child of node.childFrames ?? []) walk(child);
  };
  walk(tree.frameTree);
  const match = frames.find(
    (f) => f.id && f.id !== rootFrameId && typeof f.url === 'string' && f.url.includes(frameUrlPattern)
  );
  if (!match?.id) return null;
  return { sameOriginFramePattern: frameUrlPattern };
}

/**
 * 在 ResolvedContext 指定的 session / 同源 iframe 主世界内执行 JS 表达式并返回 value。
 * exceptionDetails 存在时抛带错误描述的 Error。
 */
export async function evaluateInContext<T>(
  cdp: FrameContextCDPClient,
  ctx: ResolvedContext,
  expression: string,
  timeoutMs = 20_000
): Promise<T> {
  const raw = await cdp.request('Runtime.evaluate', {
    expression: evaluateExpressionFor(cdp, ctx, expression),
    awaitPromise: true,
    returnByValue: true,
    ...(ctx.contextId ? { contextId: ctx.contextId } : {})
  }, timeoutMs, ctx.sessionId ?? undefined) as EvaluateResult<T>;
  if (raw.exceptionDetails) {
    throw new Error(raw.exceptionDetails.exception?.description || raw.exceptionDetails.text || '页面脚本执行失败');
  }
  return raw.result?.value as T;
}

/**
 * 在目标上下文执行表达式并返回远端对象 objectId（用于 DOM.setFileInputFiles）。
 * 同源 iframe 通过主 frame 包装返回 iframe 主世界中的 DOM 节点句柄；OOPIF 走对应 session。
 */
export async function evaluateObjectInContext(
  cdp: FrameContextCDPClient,
  ctx: ResolvedContext,
  expression: string,
  timeoutMs = 15_000
): Promise<string | null> {
  const raw = await cdp.request('Runtime.evaluate', {
    expression: evaluateExpressionFor(cdp, ctx, expression),
    returnByValue: false,
    ...(ctx.contextId ? { contextId: ctx.contextId } : {})
  }, timeoutMs, ctx.sessionId ?? undefined) as EvaluateResult<unknown>;
  if (raw.exceptionDetails) {
    throw new Error(raw.exceptionDetails.exception?.description || raw.exceptionDetails.text || '页面脚本执行失败');
  }
  return raw.result?.objectId ?? null;
}
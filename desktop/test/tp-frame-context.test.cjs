const assert = require('node:assert/strict');
const test = require('node:test');

const {
  resolveFrameContext,
  evaluateInContext,
  evaluateObjectInContext
} = require('../.build/publish/frame-context.js');

function createMockCDP(handler) {
  const calls = [];
  return {
    calls,
    async request(method, params, timeoutMs, sessionId) {
      calls.push({ method, params, timeoutMs, sessionId });
      return handler(method, params, timeoutMs, sessionId);
    }
  };
}

test('空 frameUrlPattern 返回 {} 且不发任何 CDP 请求', async () => {
  const cdp = createMockCDP(async () => {
    throw new Error('不应发起 CDP 请求');
  });
  const ctx = await resolveFrameContext(cdp, '');
  assert.deepEqual(ctx, {});
  assert.equal(cdp.calls.length, 0);
});

test('OOPIF 命中：attach 返回 sessionId，不带 contextId，evaluate 走对应 sessionId', async () => {
  const cdp = createMockCDP(async (method, params, timeoutMs, sessionId) => {
    if (method === 'Target.getTargets') {
      assert.equal(sessionId, undefined);
      return {
        targetInfos: [
          { targetId: 'page-1', type: 'page', url: 'https://channels.weixin.qq.com/platform/post/list' },
          { targetId: 'other-iframe', type: 'iframe', url: 'https://example.com/other' },
          { targetId: 'oopif-1', type: 'iframe', url: 'https://channels.weixin.qq.com/micro/content/post/create' }
        ]
      };
    }
    if (method === 'Target.attachToTarget') {
      assert.deepEqual(params, { targetId: 'oopif-1', flatten: true });
      return { sessionId: 'sess-oopif-1' };
    }
    if (method === 'Runtime.evaluate') {
      assert.equal(sessionId, 'sess-oopif-1');
      assert.equal('contextId' in params, false);
      assert.deepEqual(params, {
        expression: 'document.title',
        awaitPromise: true,
        returnByValue: true
      });
      assert.equal(timeoutMs, 20_000);
      return { result: { value: '发表视频' } };
    }
    throw new Error(`意外请求 ${method}`);
  });

  const ctx = await resolveFrameContext(cdp, '/micro/content/post/create');
  assert.deepEqual(ctx, { sessionId: 'sess-oopif-1' });
  assert.equal(ctx.contextId, undefined);
  assert.equal(cdp.calls.some((c) => c.method === 'Page.createIsolatedWorld'), false);

  const value = await evaluateInContext(cdp, ctx, 'document.title');
  assert.equal(value, '发表视频');
});

test('同源嵌套 iframe：递归遍历任意深度 childFrames、排除主 frame，走主 frame 脚本进入 iframe 主世界（不开 Runtime 域）', async () => {
  const cdp = createMockCDP(async (method, _params, _timeoutMs, sessionId) => {
    if (method === 'Target.getTargets') {
      return { targetInfos: [{ targetId: 'page-1', type: 'page', url: 'https://example.com/editor/page' }] };
    }
    if (method === 'Page.getFrameTree') {
      return {
        frameTree: {
          frame: { id: 'root-frame', url: 'https://example.com/editor/root' },
          childFrames: [
            {
              frame: { id: 'child-a', url: 'https://example.com/wrapper' },
              childFrames: [
                {
                  frame: { id: 'child-a-1', url: 'https://other.example.com/inner' },
                  childFrames: [
                    { frame: { id: 'deep-editor', url: 'https://example.com/editor/deep' } }
                  ]
                }
              ]
            },
            { frame: { id: 'child-b', url: 'https://example.com/editor/shallow' } }
          ]
        }
      };
    }
    throw new Error(`意外请求 ${method}`);
  });

  // pattern 同时匹配主 frame URL，但必须排除 rootFrameId；deep-editor 排在浅层 child-b 之前
  const ctx = await resolveFrameContext(cdp, '/editor/');
  assert.deepEqual(ctx, { sameOriginFramePattern: '/editor/' });
  assert.equal(ctx.sessionId, undefined);
  assert.equal(cdp.calls.some((c) => c.method === 'Page.createIsolatedWorld'), false);
  assert.equal(cdp.calls.some((c) => c.method === 'Runtime.enable'), false);

  const cdpEval = createMockCDP(async (method, params, timeoutMs, sessionId) => {
    assert.equal(method, 'Runtime.evaluate');
    assert.equal(sessionId, undefined, '同源 iframe 必须沿用默认 page session（sessionId=undefined，不是 browser 级 null）');
    assert.equal(timeoutMs, 5000);
    assert.equal('contextId' in params, false);
    assert.equal(params.awaitPromise, true);
    assert.equal(params.returnByValue, true);
    assert.match(params.expression, /contentWindow\.eval/);
    assert.match(params.expression, /"\/editor\/"/);
    assert.match(params.expression, /location\.href/);
    return { result: { value: 'https://example.com/editor/deep' } };
  });
  const href = await evaluateInContext(cdpEval, ctx, 'location.href', 5000);
  assert.equal(href, 'https://example.com/editor/deep');

  const cdpObj = createMockCDP(async (method, params, _timeoutMs, sessionId) => {
    assert.equal(method, 'Runtime.evaluate');
    assert.equal(sessionId, undefined);
    assert.equal(params.returnByValue, false);
    assert.match(params.expression, /contentWindow\.eval/);
    return { result: { objectId: 'obj-input' } };
  });
  assert.equal(await evaluateObjectInContext(cdpObj, ctx, 'document.querySelector("input")'), 'obj-input');
});

test('OOPIF attach 未返回 sessionId 时回退同源 frame；全部失败时返回 null', async () => {
  // 场景 A：OOPIF attach 无 sessionId -> 回退同源 frame 成功
  const cdpFallback = createMockCDP(async (method) => {
    if (method === 'Target.getTargets') {
      return { targetInfos: [{ targetId: 't1', type: 'iframe', url: 'https://a.test/embed' }] };
    }
    if (method === 'Target.attachToTarget') return {};
    if (method === 'Page.getFrameTree') {
      return {
        frameTree: {
          frame: { id: 'root', url: 'https://a.test/main' },
          childFrames: [{ frame: { id: 'f1', url: 'https://a.test/embed' } }]
        }
      };
    }
    throw new Error(`意外请求 ${method}`);
  });
  const ctxFallback = await resolveFrameContext(cdpFallback, '/embed');
  assert.deepEqual(ctxFallback, { sameOriginFramePattern: '/embed' });

  // 场景 B：无 OOPIF target 且 frameTree 仅主 frame 匹配 -> null
  const cdpOnlyRoot = createMockCDP(async (method) => {
    if (method === 'Target.getTargets') return { targetInfos: [] };
    if (method === 'Page.getFrameTree') {
      return { frameTree: { frame: { id: 'root', url: 'https://a.test/embed' } } };
    }
    throw new Error(`意外请求 ${method}`);
  });
  assert.equal(await resolveFrameContext(cdpOnlyRoot, '/embed'), null);

  // 场景 C：frameTree 无任何非根帧匹配 -> null
  const cdpNoMatch = createMockCDP(async (method) => {
    if (method === 'Target.getTargets') return {};
    if (method === 'Page.getFrameTree') {
      return {
        frameTree: {
          frame: { id: 'root', url: 'https://a.test/' },
          childFrames: [{ frame: { id: 'f1', url: 'https://a.test/other' } }]
        }
      };
    }
    throw new Error(`意外请求 ${method}`);
  });
  assert.equal(await resolveFrameContext(cdpNoMatch, '/embed'), null);
});

test('evaluateInContext：主 frame {} 不带 contextId、sessionId undefined；返回原始 value', async () => {
  const cdp = createMockCDP(async (method, params, timeoutMs, sessionId) => {
    assert.equal(method, 'Runtime.evaluate');
    assert.equal(sessionId, undefined);
    assert.equal(timeoutMs, 20_000);
    assert.deepEqual(params, { expression: '1 + 1', awaitPromise: true, returnByValue: true });
    return { result: { value: 2 } };
  });
  assert.equal(await evaluateInContext(cdp, {}, '1 + 1'), 2);
});

test('evaluateInContext：exceptionDetails 优先 exception.description，其次 text，最后默认文案', async () => {
  const cases = [
    [
      { text: 'Uncaught', exception: { description: 'ReferenceError: x is not defined' } },
      'ReferenceError: x is not defined'
    ],
    [{ text: 'Uncaught SyntaxError' }, 'Uncaught SyntaxError'],
    [{}, '页面脚本执行失败']
  ];
  for (const [exceptionDetails, expected] of cases) {
    const cdp = createMockCDP(async () => ({ exceptionDetails }));
    await assert.rejects(
      evaluateInContext(cdp, { contextId: 9 }, 'boom()'),
      (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, expected);
        return true;
      }
    );
  }
});

test('frame 重载导致 Execution context destroyed：每轮重新 resolveFrameContext 后恢复', async () => {
  let round = 0;
  const cdp = createMockCDP(async (method, params, _timeoutMs, sessionId) => {
    if (method === 'Target.getTargets') {
      return { targetInfos: [{ targetId: 'oopif', type: 'iframe', url: 'https://channels.weixin.qq.com/micro/content/post/create' }] };
    }
    if (method === 'Target.attachToTarget') {
      return { sessionId: round === 0 ? 'sess-old' : 'sess-new' };
    }
    if (method === 'Runtime.evaluate') {
      if (sessionId === 'sess-old') {
        throw new Error('Execution context was destroyed.');
      }
      assert.equal(sessionId, 'sess-new');
      assert.equal(params.expression, 'document.querySelector("input").value');
      return { result: { value: '新短标题' } };
    }
    throw new Error(`意外请求 ${method}`);
  });

  const ctx1 = await resolveFrameContext(cdp, 'micro/content/post/create');
  await assert.rejects(
    evaluateInContext(cdp, ctx1, 'document.querySelector("input").value'),
    /Execution context was destroyed/
  );

  // 下一轮重试不缓存旧 ctx，重新 resolve
  round = 1;
  const ctx2 = await resolveFrameContext(cdp, 'micro/content/post/create');
  assert.notEqual(ctx2.sessionId, ctx1.sessionId);
  const title = await evaluateInContext(cdp, ctx2, 'document.querySelector("input").value');
  assert.equal(title, '新短标题');
});

test('DOM 域请求约定：在 OOPIF ctx.sessionId 上传文件成功，主 session 找不到 OOPIF nodeId', async () => {
  const cdp = createMockCDP(async (method, params, _timeoutMs, sessionId) => {
    if (method === 'Target.getTargets') {
      return { targetInfos: [{ targetId: 'oopif-dom', type: 'iframe', url: 'https://channels.weixin.qq.com/micro/content/post/create' }] };
    }
    if (method === 'Target.attachToTarget') return { sessionId: 'sess-dom' };
    if (method === 'DOM.enable') {
      assert.equal(sessionId, 'sess-dom');
      return {};
    }
    if (method === 'DOM.getDocument') {
      return { root: { nodeId: sessionId === 'sess-dom' ? 10 : 1 } };
    }
    if (method === 'DOM.querySelector') {
      if (sessionId !== 'sess-dom') throw new Error('Could not find node with given id');
      return { nodeId: 99 };
    }
    if (method === 'DOM.setFileInputFiles') {
      if (sessionId !== 'sess-dom') throw new Error('Could not find node with given id');
      assert.deepEqual(params, { files: ['F:/video/demo.mp4'], nodeId: 99 });
      return {};
    }
    throw new Error(`意外请求 ${method}`);
  });

  const ctx = await resolveFrameContext(cdp, 'micro/content/post/create');
  // 模拟 TP-P05 接线方式：DOM.* 请求第 4 参统一传 ctx.sessionId ?? null
  await cdp.request('DOM.enable', undefined, undefined, ctx.sessionId ?? null);
  await cdp.request('DOM.getDocument', { depth: -1 }, undefined, ctx.sessionId ?? null);
  const { nodeId } = await cdp.request('DOM.querySelector', { nodeId: 10, selector: 'input[type=file]' }, undefined, ctx.sessionId ?? null);
  await cdp.request('DOM.setFileInputFiles', { files: ['F:/video/demo.mp4'], nodeId }, 15000, ctx.sessionId ?? null);

  // 对照：主 session 下 querySelector 报错
  await assert.rejects(
    cdp.request('DOM.querySelector', { nodeId: 1, selector: 'input[type=file]' }, undefined, null),
    /Could not find node with given id/
  );
});

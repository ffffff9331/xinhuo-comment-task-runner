(function () {
  const SINGLETON_KEY = "__xinhuoTaskRunnerSingleton__";
  const SCRIPT_VERSION = "0.1.54";
  const contextRuntime = chrome.runtime;
  const previous = globalThis[SINGLETON_KEY];
  if (previous?.version === SCRIPT_VERSION && previous.isAlive?.()) return;
  previous?.dispose?.();
  const instance = {
    version: SCRIPT_VERSION,
    active: true,
    isAlive() {
      try {
        return Boolean(instance.active && contextRuntime.id && contextRuntime.getURL("")
          && contextRuntime.onMessage.hasListener(onMessage));
      } catch (_) { return false; }
    },
    dispose() {
      instance.active = false;
      try { contextRuntime.onMessage.removeListener(onMessage); } catch (_) {}
    }
  };
  globalThis[SINGLETON_KEY] = instance;

  let activeRunId = "";
  const cancelledRunIds = new Set();
  let claimOperation = null;
  let claimActionStarted = false;
  let requiresExplicitRunId = false;

  contextRuntime.onMessage.addListener(onMessage);
  function onMessage(message, _sender, sendResponse) {
    if (!isCurrentInstance()) return false;
    if (message?.type === "CHECK_XINHUO_CONTENT") {
      sendResponse({ ok: true, version: SCRIPT_VERSION, claimProtocol: 1,
        documentStartedAt: globalThis.performance?.timeOrigin, ...inspectMarketplace(message.settings || {}) });
      return true;
    }
    if (message?.type === "CANCEL_XINHUO_RUN") {
      if (message.runId) cancelledRunIds.add(message.runId);
      if (message.reset) {
        if (activeRunId) cancelledRunIds.add(activeRunId);
        if (claimOperation?.runId) cancelledRunIds.add(claimOperation.runId);
        activeRunId = "";
        claimOperation = null;
        claimActionStarted = false;
        requiresExplicitRunId = true;
      } else if (!message.runId || message.runId === activeRunId) {
        if (activeRunId) cancelledRunIds.add(activeRunId);
        activeRunId = "";
      }
      sendResponse({ ok: true });
      return true;
    }
    if (message?.type === "XINHUO_INSPECT_CURRENT_TASK") {
      try {
        sendResponse(inspectCurrentTask(message.task || {}));
      } catch (error) {
        sendResponse({ ok: false, inspectionState: "unknown", message: error.message || String(error) });
      }
      return true;
    }
    if (message?.runId && cancelledRunIds.has(message.runId)) {
      sendResponse({ ok: false, cancelled: true, message: "旧任务已取消" });
      return true;
    }
    if (requiresExplicitRunId && !message?.runId) {
      sendResponse({ ok: false, cancelled: true, message: "流程已停止，等待新运行指令" });
      return true;
    }
    if (message?.type === "XINHUO_SELECT_AND_CLAIM") {
      if (claimOperation) {
        if (claimOperation.runId === message.runId) claimOperation.promise.then(sendResponse);
        else sendResponse({ ok: false, conflict: true, message: "旧接单操作尚未结束" });
        return true;
      }
      activeRunId = message.runId || `manual-${Date.now()}`;
      claimActionStarted = false;
      const operation = { runId: activeRunId };
      claimOperation = operation;
      operation.promise = Promise.resolve()
        .then(() => {
          if (cancelledRunIds.has(operation.runId) || activeRunId !== operation.runId || !isCurrentInstance()) throw new Error("薪火流程已停止");
          return selectAndClaim(message.settings || {}, message.attemptedTaskRecords || [], message.attemptedTaskKeys || []);
        })
        .catch((error) => ({ ok: false, message: error.message || String(error) }))
        .finally(() => { if (claimOperation === operation) claimOperation = null; });
      operation.promise.then(sendResponse);
      return true;
    }
    if (message?.type === "DEBUG_XINHUO_OPEN_FIRST_TASK") {
      if (claimOperation) {
        if (claimOperation.runId === message.runId) claimOperation.promise.then(sendResponse);
        else sendResponse({ ok: false, conflict: true, message: "旧任务操作尚未结束" });
        return true;
      }
      activeRunId = message.runId || `manual-${Date.now()}`;
      claimActionStarted = false;
      const operation = { runId: activeRunId };
      claimOperation = operation;
      operation.promise = Promise.resolve()
        .then(() => {
          if (cancelledRunIds.has(operation.runId) || activeRunId !== operation.runId || !isCurrentInstance()) throw new Error("薪火流程已停止");
          return openFirstReadyTask(message.settings || {}, message.attemptedTaskRecords || [], message.attemptedTaskKeys || []);
        })
        .catch((error) => ({ ok: false, message: error.message || String(error) }))
        .finally(() => { if (claimOperation === operation) claimOperation = null; });
      operation.promise.then(sendResponse);
      return true;
    }
    if (message?.type === "DEBUG_XINHUO_CLAIM_CURRENT_TASK") {
      if (claimOperation) {
        if (claimOperation.runId === message.runId) claimOperation.promise.then(sendResponse);
        else sendResponse({ ok: false, conflict: true, message: "旧任务操作尚未结束" });
        return true;
      }
      activeRunId = message.runId || `manual-${Date.now()}`;
      claimActionStarted = false;
      const operation = { runId: activeRunId };
      claimOperation = operation;
      operation.promise = Promise.resolve()
        .then(() => {
          if (cancelledRunIds.has(operation.runId) || activeRunId !== operation.runId || !isCurrentInstance()) throw new Error("薪火流程已停止");
          return claimCurrentTask(message.settings || {}, message.task || {});
        })
        .catch((error) => ({ ok: false, message: error.message || String(error) }))
        .finally(() => { if (claimOperation === operation) claimOperation = null; });
      operation.promise.then(sendResponse);
      return true;
    }
    if (message?.type === "XINHUO_SUBMIT_VERIFICATION") {
      activeRunId = message.runId || `manual-${Date.now()}`;
      submitVerification(message.settings || {}, message.task || {})
        .then(sendResponse)
        .catch((error) => sendResponse({ ok: false, message: error.message || String(error) }));
      return true;
    }
    if (message?.type === "XINHUO_CONFIRM_AND_WAIT_VERIFICATION") {
      activeRunId = message.runId || `manual-${Date.now()}`;
      confirmAndWaitVerification(message.settings || {}, message.task || {})
        .then(sendResponse)
        .catch((error) => sendResponse({ ok: false, message: error.message || String(error) }));
      return true;
    }
    if (message?.type === "XINHUO_WAIT_FOR_SUBMISSION_RESULT") {
      activeRunId = message.runId || `manual-${Date.now()}`;
      waitForSubmissionResult(message.settings || {}, message.task || {})
        .then(sendResponse)
        .catch((error) => sendResponse({ ok: false, message: error.message || String(error) }));
      return true;
    }
    return false;
  }

  function isCurrentInstance() {
    return globalThis[SINGLETON_KEY] === instance && instance.isAlive();
  }

  function inspectMarketplace(settings) {
    const text = normalize(document.querySelector("main")?.innerText || "");
    const ongoing = text.match(/普通进行中\s*(\d+)/);
    const review = text.match(/待复核\s*(\d+)/);
    const verifying = text.match(/验证中\s*(\d+)/);
    // The first render contains zero counters and "当前等级 --" before the
    // signed-in account response arrives. Those zeroes do not prove idleness.
    const accountReady = Boolean(text.match(/当前等级\s*[A-Z]{1,3}\+?(?=\s|[\u4e00-\u9fff])/)
      && ongoing && review && verifying);
    const candidates = location.pathname === "/tasks" ? collectCandidates() : [];
    const minimum = Math.max(0, Number(settings.xinhuoMinTaskBounty) || 0);
    return {
      path: location.pathname,
      total: location.pathname === "/tasks" ? findMarketplaceTaskAnchors().length : 0,
      ready: candidates.filter((task) => task.ready).length,
      eligible: candidates.filter((task) => task.ready && meetsMinimumBounty(task, minimum)).length,
      cooling: candidates.filter((task) => task.cooldownMs > 0).length,
      ongoing: ongoing ? Number(ongoing[1]) : null,
      review: review ? Number(review[1]) : null,
      verifying: verifying ? Number(verifying[1]) : null,
      accountReady,
      idleConfirmed: location.pathname === "/tasks" && accountReady
        && Number(ongoing[1]) === 0 && Number(review[1]) === 0 && Number(verifying[1]) === 0
    };
  }

  async function selectAndClaim(settings, attemptedTaskRecords, attemptedTaskKeys = []) {
    const runId = activeRunId;
    await ensureTasksPage(settings);
    assertActive(runId);
    const attempts = normalizeAttemptedTaskRecords(attemptedTaskRecords, attemptedTaskKeys);
    const pollMs = Math.max(500, Number(settings.cooldownPollMs) || 500);
    const minBounty = Math.max(0, Number(settings.xinhuoMinTaskBounty) || 0);
    let lastReportAt = 0;

    if (hasAlreadyClaimed()) {
      return getManuallyClaimedTask();
    }

    while (true) {
      assertActive(runId);
      if (hasAlreadyClaimed()) return getManuallyClaimedTask();
      const attempted = getActiveAttemptedTaskKeys(attempts);
      const candidates = collectCandidates().filter((task) => meetsMinimumBounty(task, minBounty));
      const ready = candidates.filter((task) => task.ready && !task.attempted && !attempted.has(task.taskKey));
      const imminent = candidates.filter((task) => isClaimWindowCandidate(task) && !task.attempted && !attempted.has(task.taskKey)).sort((a, b) => a.cooldownMs - b.cooldownMs);
      const next = ready[0] || imminent[0];
      if (next) {
        report(`${next.ready ? `发现 ${ready.length} 笔可立即接取的薪火任务，准备接取` : `发现薪火任务进入 1 分钟抢单窗口（${formatDuration(next.cooldownMs)}）`}：${next.title || next.handle || "未命名任务"}`);
        try {
          return await openAndClaim(next, settings, runId);
        } catch (error) {
          assertActive(runId);
          const guardRejected = error.failureType === "claim_guard_rejected";
          // Preserve the candidate identity even when navigation or hydration fails.
          return { ok: false, uncertain: claimActionStarted, retryable: !guardRejected && !claimActionStarted && !hasAlreadyClaimed(), returnToMarketplace: !guardRejected && !claimActionStarted && !hasAlreadyClaimed(),
            failureType: error.failureType || "",
            message: error.message || String(error),
            task: { taskKey: next.taskKey, detailPath: new URL(next.href).pathname, claimed: hasAlreadyClaimed() } };
        }
      }

      const cooling = candidates.filter((task) => task.cooldownMs > 0).sort((a, b) => a.cooldownMs - b.cooldownMs);
      if (Date.now() - lastReportAt > 15000) {
        lastReportAt = Date.now();
        report(buildSelectionStatus(candidates, attempted, minBounty));
      }
      await wait(pollMs);
    }
  }

  // A bare "已检查 N 笔任务" hides why nothing is claimable. Spell out the
  // breakdown (deduped / blocked by tier or quota / below bounty / cooling)
  // the same way the Lighthouse runner does.
  function buildSelectionStatus(bountyPassed, attemptedSet, minBounty) {
    const deduped = bountyPassed.filter((task) => attemptedSet.has(task.taskKey)).length;
    const lowBountyNote = minBounty > 0;
    const blockedIdle = bountyPassed.filter((task) => !task.ready && task.cooldownMs <= 0 && !attemptedSet.has(task.taskKey)).length;
    const cooling = bountyPassed.filter((task) => task.cooldownMs > 0).sort((a, b) => a.cooldownMs - b.cooldownMs);
    const detail = `去重 ${deduped} 笔、状态暂不可接 ${blockedIdle} 笔`;
    if (cooling[0]) {
      return `薪火最近可接互动任务仍在冷却：${formatDuration(cooling[0].cooldownMs)}（${detail}），继续在广场等待`;
    }
    return `薪火任务广场已检查 ${bountyPassed.length} 笔评论、点赞或评论+点赞任务，暂无可立即接取（${detail}${lowBountyNote ? `、低于 ${minBounty} KX 已过滤` : ""}），继续等待刷新`;
  }

  async function openFirstReadyTask(settings, attemptedTaskRecords, attemptedTaskKeys = []) {
    const runId = activeRunId;
    await ensureTasksPage(settings);
    assertActive(runId);
    const attempts = normalizeAttemptedTaskRecords(attemptedTaskRecords, attemptedTaskKeys);
    const pollMs = Math.max(500, Number(settings.cooldownPollMs) || 500);
    const minBounty = Math.max(0, Number(settings.xinhuoMinTaskBounty) || 0);
    let lastReportAt = 0;

    if (hasAlreadyClaimed()) {
      const claimed = getManuallyClaimedTask();
      return { ...claimed, message: "当前薪火详情已接单，保留订单进入下一步" };
    }

    while (true) {
      assertActive(runId);
      const attempted = getActiveAttemptedTaskKeys(attempts);
      const candidates = collectCandidates().filter((task) => meetsMinimumBounty(task, minBounty));
      const ready = candidates.filter((task) => task.ready && !task.attempted && !attempted.has(task.taskKey));
      const imminent = candidates.filter((task) => isClaimWindowCandidate(task) && !task.attempted && !attempted.has(task.taskKey)).sort((a, b) => a.cooldownMs - b.cooldownMs);
      const candidate = ready[0] || imminent[0];
      if (candidate) {
        report(`已点击薪火任务入口：${candidate.title || candidate.handle || candidate.taskKey}，等待详情页加载`);
        candidate.anchor.click();
        await waitFor(() => location.pathname === new URL(candidate.href).pathname, 15000, "打开薪火任务详情超时");
        await waitFor(() => Boolean(findClaimButton() || hasAlreadyClaimed()), 15000, "薪火任务详情未显示接取状态");
        assertActive(runId);
        const task = buildOpenedTask(candidate);
        report(`已打开薪火任务详情：${task.taskType || "互动"} ${Number(task.bounty || 0).toFixed(3)} KX，尚未接单`);
        return { ok: true, task, message: "已打开首个当前等级可接的薪火任务详情" };
      }

      if (Date.now() - lastReportAt > 15000) {
        lastReportAt = Date.now();
        report(buildSelectionStatus(candidates, attempted, minBounty));
      }
      await wait(pollMs);
    }
  }

  async function claimCurrentTask(settings, openedTask = {}) {
    const runId = activeRunId;
    assertActive(runId);
    assertCurrentClaimedTask(openedTask);
    if (hasAlreadyClaimed()) {
      const claimed = getManuallyClaimedTask(openedTask);
      return { ...claimed, message: "当前薪火任务已经接取" };
    }
    const detailText = normalize(document.body.innerText || "");
    const candidate = {
      taskKey: location.pathname,
      taskType: openedTask.taskType || (/评论\+点赞/.test(detailText) ? "评论+点赞" : (/评论/.test(detailText) ? "评论" : (/点赞/.test(detailText) ? "点赞" : ""))),
      bounty: Number(openedTask.bounty) || parseBounty(detailText),
      handle: openedTask.handle || (detailText.match(/@[A-Za-z0-9_]{1,20}/) || [""])[0],
      title: openedTask.candidateTitle || openedTask.title || "当前薪火任务"
    };
    return claimCurrentDetail(candidate, settings, runId, Date.now());
  }

  function buildOpenedTask(candidate) {
    const detailText = normalize(document.body.innerText || "");
    const tweetUrl = Array.from(document.querySelectorAll('a[href*="x.com/"][href*="/status/"]'))
      .map((link) => link.href)
      .find(Boolean) || "";
    return {
      platform: "xinhuo",
      claimed: hasAlreadyClaimed(),
      detailPath: location.pathname,
      taskKey: location.pathname,
      taskType: candidate.taskType,
      bounty: candidate.bounty,
      handle: candidate.handle,
      candidateTitle: candidate.title,
      tweetUrl,
      detailText: detailText.slice(0, 1000),
      minReplyChineseChars: 10
    };
  }

  function collectCandidates() {
    const anchors = findMarketplaceTaskAnchors();
    return anchors.map((anchor) => {
      const text = normalize(anchor.innerText || "");
      const href = normalizeMarketplaceTaskHref(anchor);
      if (!text || !href) return null;
      const taskType = /评论\+点赞/.test(text) ? "评论+点赞" : (/评论/.test(text) ? "评论" : (/点赞/.test(text) ? "点赞" : ""));
      const explicitlyReady = /可立即接取|立即接取/.test(text);
      const blocked = isCandidateBlocked(text + " " + (anchor.getAttribute("aria-label") || ""));
      const cooldownMs = parseCooldownMs(text);
      const bounty = parseBounty(text);
      const handle = (text.match(/@[A-Za-z0-9_]{1,20}/) || [""])[0];
      const titlePrefix = handle ? text.split(handle)[0] : text;
      const title = titlePrefix.replace(/冷却中，暂不可进入：|任务状态|等待释放/g, "").trim();
      const taskKey = new URL(href).pathname;
      return {
        anchor,
        href,
        text,
        taskType,
        bounty,
        handle,
        title,
        taskKey,
        cooldownMs,
        // “开放接取” only means the publisher has opened the task.  A card
        // is safe to claim only when the marketplace explicitly marks it as
        // immediately claimable for the current account.
        ready: Boolean(taskType && explicitlyReady && !blocked && cooldownMs <= 0 && anchor.getAttribute("aria-disabled") !== "true"),
        attempted: false
      };
    }).filter(Boolean).filter((task) => task.taskType && !isCandidateBlocked(task.text));
  }

  function findMarketplaceTaskAnchors() {
    return Array.from(document.querySelectorAll("a[href]")).filter((anchor) => {
      if (!normalizeMarketplaceTaskHref(anchor)) return false;
      return !anchor.closest?.("nav, header, footer, [data-task-history], [aria-label*='历史']");
    });
  }

  function normalizeMarketplaceTaskHref(anchor) {
    try {
      const url = new URL(anchor?.getAttribute?.("href") || anchor?.href || "", location.href);
      if (url.origin !== location.origin || !/^\/tasks\/[^/?#]+$/.test(url.pathname)) return "";
      return url.href;
    } catch (_) {
      return "";
    }
  }

  function isCandidateBlocked(text) {
    return /当前等级不可接取|当前等级无席位|无席位|已满|已接取|进行中|待复核|额度不足|接单额度不足|今日接单.*上限|已达.*上限/.test(text);
  }

  function normalizeAttemptedTaskRecords(records, legacyKeys = []) {
    const now = Date.now();
    const normalized = (Array.isArray(records) ? records : [])
      .filter((item) => item && typeof item.key === "string")
      .map((item) => ({ key: item.key, expiresAt: Number(item.expiresAt) || 0 }))
      .filter((item) => item.expiresAt > now);
    if (normalized.length || !Array.isArray(legacyKeys)) return normalized;
    return legacyKeys.filter((key) => typeof key === "string" && key)
      .map((key) => ({ key, expiresAt: Number.MAX_SAFE_INTEGER }));
  }

  function getActiveAttemptedTaskKeys(records) {
    const now = Date.now();
    return new Set((Array.isArray(records) ? records : [])
      .filter((item) => item && item.expiresAt > now)
      .map((item) => item.key));
  }

  function meetsMinimumBounty(task, minimum) {
    if (minimum <= 0) return true;
    // The list sometimes renders the estimate as "-- KX" even for a task
    // that can be claimed.  Do not invent a value to satisfy a positive filter.
    return task.bounty > 0 && task.bounty + 0.000001 >= minimum;
  }

  function isClaimWindowCandidate(task) {
    return Boolean(task && !task.ready && Number(task.cooldownMs) > 0 && Number(task.cooldownMs) <= 60000
      && task.anchor?.getAttribute?.("aria-disabled") !== "true");
  }

  async function openAndClaim(candidate, settings, runId) {
    assertActive(runId);
    const claimStartedAt = Date.now();
    report(`已点击薪火任务入口：${candidate.title || candidate.handle || candidate.taskKey}，等待详情页加载`);
    candidate.anchor.click();
    await waitFor(() => location.pathname === new URL(candidate.href).pathname, 15000, "打开薪火任务详情超时");
    assertActive(runId);
    const seatRelease = await waitForClaimButtonAfterHydration(settings, runId);
    assertActive(runId);
    if (seatRelease?.returnToMarketplace) {
      return {
        ok: false,
        retryable: true,
        returnToMarketplace: true,
        message: seatRelease.message,
        task: buildUnclaimedTask(candidate, seatRelease)
      };
    }
    report("薪火任务详情已打开，正在定位接取按钮");
    assertActive(runId);

    return claimCurrentDetail(candidate, settings, runId, claimStartedAt);
  }

  // Marketplace state can be stale during competitive claims. The official
  // detail countdown decides whether to wait here or return to the plaza.
  async function waitForClaimButtonAfterHydration(settings, runId) {
    const timeoutMs = Math.max(15000, Number(settings.lockSeatTimeoutMs) || 60000);
    const pollMs = Math.min(Math.max(Number(settings.cooldownPollMs) || 500, 250), 500);
    const started = Date.now();
    let lastReportAt = 0;
    let lastCountdown = null;
    while (Date.now() - started < timeoutMs) {
      assertActive(runId);
      if (hasAlreadyClaimed() || findClaimButton()) return;

      const text = normalize(document.body.innerText || "");
      const remainingMs = parseDetailReleaseCountdownMs(text);
      if (remainingMs !== null) {
        const plan = getDetailSeatReleasePlan(remainingMs);
        if (plan.returnToMarketplace) {
          const message = `当前轮次席位已被抢完，下一席位约 ${formatDuration(remainingMs)} 后释放；返回广场，剩余 1 分钟时重新进入抢位`;
          report(message);
          return { ...plan, message };
        }
        if (remainingMs > 1000) {
          if (remainingMs !== lastCountdown && Date.now() - lastReportAt > 1000) {
            lastCountdown = remainingMs;
            lastReportAt = Date.now();
            report(`详情页放号倒计时：${formatDuration(remainingMs)}，最后 1 秒进入抢单窗口`);
          }
          await wait(Math.min(Math.max(250, remainingMs - 1000), 5000));
          continue;
        }
        if (Date.now() - lastReportAt > 1000) {
          lastReportAt = Date.now();
          report(`详情页进入最后 1 秒抢单窗口：${formatDuration(Math.max(0, remainingMs))}`);
        }
        await wait(50);
        continue;
      }

      if (Date.now() - lastReportAt > 1500) {
        lastReportAt = Date.now();
        report("等待薪火详情页接取按钮可用");
      }
      await wait(pollMs);
    }
    throw new Error("薪火任务详情未显示接取状态");
  }

  function getDetailSeatReleasePlan(remainingMs) {
    const value = Math.max(0, Number(remainingMs) || 0);
    const detailWaitWindowMs = 60 * 1000;
    if (value <= detailWaitWindowMs) return { returnToMarketplace: false, retryAt: 0 };
    return {
      returnToMarketplace: true,
      retryAt: Date.now() + value - detailWaitWindowMs,
      retryAfterMs: value - detailWaitWindowMs
    };
  }

  function parseDetailReleaseCountdownMs(text) {
    const value = normalize(text);
    const seconds = value.match(/等待\s*(\d+)\s*秒(?:释放|开放)?(?:下一个)?席位?/i);
    if (seconds) return Number(seconds[1]) * 1000;
    const clock = value.match(/等待\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/i);
    if (!clock) return null;
    const hasHours = Boolean(clock[3]);
    const hours = hasHours ? Number(clock[1]) : 0;
    const minutes = hasHours ? Number(clock[2]) : Number(clock[1]);
    const secondsPart = hasHours ? Number(clock[3]) : Number(clock[2]);
    return (hours * 3600 + minutes * 60 + secondsPart) * 1000;
  }

  async function claimCurrentDetail(candidate, settings, runId, claimStartedAt) {
    const claimButton = findClaimButton();
    if (!claimButton && !hasAlreadyClaimed()) throw new Error("当前详情没有可用接取按钮，也没有已接订单，未执行接取");
    if (claimButton) {
      assertActive(runId);
      const task = buildOpenedTask(candidate);
      const intent = await contextRuntime.sendMessage({
        type: "XINHUO_CLAIM_INTENT", runId, task
      });
      if (!intent?.ok) {
        const error = new Error(intent?.error || "接单意图未保存，未点击接取");
        error.failureType = intent?.failureType === "old_reply_protected" ? intent.failureType : "claim_guard_rejected";
        throw error;
      }
      assertActive(runId);
      if (location.pathname !== task.taskKey || (intent.taskKey && intent.taskKey !== task.taskKey)) {
        throw new Error("接单确认期间页面已切换，未点击接取");
      }
      const currentClaimButton = findClaimButton();
      if (!currentClaimButton) throw new Error("接单确认后接取按钮已变化，未点击接取");
      claimActionStarted = true;
      currentClaimButton.click();
      await waitFor(
        () => findClaimRiskConfirmButton() || hasAlreadyClaimed(),
        Math.min(15000, Math.max(5000, Number(settings.lockSeatTimeoutMs) || 60000)),
        "接取薪火任务后未显示风险确认或锁定状态"
      );
      assertActive(runId);
      const riskConfirmButton = findClaimRiskConfirmButton();
      if (riskConfirmButton) {
        report("检测到薪火接取前安全提醒，正在确认继续接取");
        riskConfirmButton.click();
      }
      const claimOutcome = await waitForClaimOutcome(settings, runId);
      assertActive(runId);
      if (!claimOutcome.claimed) {
        const remainingMs = parseDetailReleaseCountdownMs(normalize(document.body.innerText || ""));
        const seatRelease = remainingMs === null ? {} : getDetailSeatReleasePlan(remainingMs);
        const task = buildUnclaimedTask(candidate, seatRelease);
        const message = seatRelease.returnToMarketplace
          ? `本轮席位已被抢完，下一席位约 ${formatDuration(remainingMs)} 后释放；返回广场，剩余 1 分钟时重新进入抢位`
          : `薪火未接到任务：${claimOutcome.reason}，立即返回任务广场继续扫描`;
        report(message);
        return {
          ok: false,
          retryable: true,
          returnToMarketplace: true,
          message,
          task
        };
      }
    }

    assertActive(runId);
    const task = buildClaimedTask({
      claimStartedAt,
      source: "xinhuo_task_detail",
      taskKey: candidate.taskKey,
      taskType: candidate.taskType,
      bounty: candidate.bounty,
      handle: candidate.handle,
      candidateTitle: candidate.title
    });
    report(`已接取薪火 ${task.taskType} 任务：${task.bounty.toFixed(3)} KX，等待薪火网站打开目标 X`);
    return { ok: true, task };
  }

  function buildUnclaimedTask(candidate, seatRelease = {}) {
    return {
      source: "xinhuo_seat_taken",
      claimed: false,
      detailPath: candidate.taskKey,
      taskKey: candidate.taskKey,
      taskType: candidate.taskType,
      bounty: candidate.bounty,
      handle: candidate.handle,
      candidateTitle: candidate.title,
      retryAt: Number(seatRelease.retryAt) || 0
    };
  }

  function getManuallyClaimedTask(openedTask = {}) {
    const overrides = {
      source: "xinhuo_manual_claim",
      taskKey: location.pathname,
      candidateTitle: openedTask.candidateTitle || "手动接取的薪火任务"
    };
    if (openedTask.taskType) overrides.taskType = openedTask.taskType;
    if (Number(openedTask.bounty) > 0) overrides.bounty = Number(openedTask.bounty);
    if (openedTask.handle) overrides.handle = openedTask.handle;
    const task = buildClaimedTask(overrides);
    report(`检测到你已手动接取薪火 ${task.taskType} 任务，自动接管回复流程`);
    return { ok: true, task };
  }

  function buildClaimedTask(overrides = {}) {
    const detailText = normalize(document.body.innerText || "");
    if (/当前等级不可接取|当前等级无席位|无席位|接取失败|任务已满/.test(detailText)) {
      throw new Error("薪火任务不可接取：" + extractUnavailableReason(detailText));
    }
    const tweetUrl = Array.from(document.querySelectorAll('a[href*="x.com/"][href*="/status/"]'))
      .map((link) => link.href)
      .find(Boolean);
    if (!tweetUrl) throw new Error("薪火任务详情未找到目标 X 推文链接");
    return {
      platform: "xinhuo",
      claimed: true,
      detailPath: location.pathname,
      source: "xinhuo_task_detail",
      taskKey: location.pathname,
      taskType: /评论\+点赞/.test(detailText) ? "评论+点赞" : (/评论/.test(detailText) ? "评论" : (/点赞/.test(detailText) ? "点赞" : "")),
      bounty: parseBounty(detailText),
      tweetUrl,
      detailText: detailText.slice(0, 1000),
      minReplyChineseChars: 10,
      ...overrides
    };
  }

  function assertCurrentClaimedTask(task) {
    const expectedPath = String(task?.detailPath || task?.claimedDetailPath || "").trim();
    if (expectedPath && location.pathname !== expectedPath) {
      throw new Error(`薪火订单详情已变化：期望 ${expectedPath}，当前 ${location.pathname}`);
    }
    if (!/^\/tasks\/[^/?#]+$/.test(location.pathname)) {
      throw new Error(`当前不是已接取的薪火订单详情：${location.pathname}`);
    }
    if (task?.tweetUrl && getOfficialTweetMatch(task.tweetUrl) !== "matched") {
      throw new Error("薪火详情的目标推文未加载或与当前订单不一致");
    }
  }

  function getOfficialTweetMatch(expectedUrl) {
    const tweetId = (value) => {
      try {
        const url = new URL(String(value || ""));
        if (url.protocol !== "https:" || !["x.com", "twitter.com"].includes(url.hostname)
            || url.port || url.username || url.password) return "";
        return url.pathname.match(/^\/[A-Za-z0-9_]+\/status\/([0-9]+)(?:\/(?:photo|video)\/[1-9][0-9]*)?\/?$/)?.[1] || "";
      } catch (_) { return ""; }
    };
    const expectedId = tweetId(expectedUrl);
    if (!expectedId) return "different";
    const detail = document.querySelector("main.task-detail-page") || document.querySelector("main");
    const targets = new Set(Array.from(detail?.querySelectorAll("a[href]") || [])
      .filter(isOfficialElementVisible).map((link) => tweetId(link.href)).filter(Boolean));
    if (!targets.size) return "missing";
    return targets.size === 1 && targets.has(expectedId) ? "matched" : "different";
  }

  function isOfficialElementVisible(element) {
    if (!element) return false;
    for (let node = element; node; node = node.parentElement) {
      const rect = node.getBoundingClientRect?.();
      const style = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
      if (node.hidden || node.getAttribute?.("aria-hidden") === "true" || (rect && (rect.width <= 0 || rect.height <= 0))
          || style?.display === "none" || /^(hidden|collapse)$/.test(style?.visibility || "") || style?.opacity === "0") return false;
    }
    return true;
  }

  async function submitVerification(settings, task = {}) {
    const runId = activeRunId;
    assertActive(runId);
    assertCurrentClaimedTask(task);
    const taskPath = location.pathname;
    const existingState = getSubmissionState();
    if (existingState?.kind === "unknown") throw new Error("薪火核验状态有冲突或结果不明，未重复提交");
    if (existingState) return { ok: true, alreadySubmitted: true, state: existingState.kind, final: existingState.final,
      success: existingState.success, evidence: buildSubmissionEvidence(task, existingState), message: existingState.message };
    const button = findVerificationButton();
    if (!button) throw new Error("薪火详情未找到“提交并使用 X API 核验”按钮");
    button.scrollIntoView({ block: "center", inline: "nearest" });
    report("X 回复完成，正在点击薪火“提交并使用 X API 核验”");
    assertActive(runId);
    button.click();
    await waitFor(() => {
      return hasVerificationBeenSubmitted(taskPath);
    }, Math.max(10000, Number(settings.lockSeatTimeoutMs) || 60000), "薪火提交核验后未确认状态变化");
    assertActive(runId);
    return { ok: true, message: "薪火已提交 X API 核验" };
  }

  async function confirmAndWaitVerification(settings, task = {}) {
    const runId = activeRunId;
    assertActive(runId);
    assertCurrentClaimedTask(task);
    const existingState = getSubmissionState();
    if (existingState?.kind === "unknown") throw new Error("薪火核验状态有冲突或结果不明，未重复提交");
    if (existingState) return { ok: true, alreadySubmitted: true, state: existingState.kind, final: existingState.final,
      success: existingState.success, evidence: buildSubmissionEvidence(task, existingState), message: existingState.message };
    const submit = await submitVerification(settings, task);
    assertActive(runId);
    const result = await waitForSubmissionResult(settings, task);
    assertActive(runId);
    return { ...submit, ...result, message: result.message || submit.message };
  }

  async function waitForSubmissionResult(settings, task = {}) {
    const runId = activeRunId;
    assertCurrentClaimedTask(task);
    const timeoutMs = Math.max(15000, Number(settings.lockSeatTimeoutMs) || 60000);
    const state = await waitFor(() => {
      assertActive(runId);
      assertCurrentClaimedTask(task);
      const status = getSubmissionState();
      return status?.kind === "unknown" ? null : status;
    }, timeoutMs, "薪火未显示任务已提交、待复核或核验成功状态");
    assertActive(runId);
    return {
      ok: true,
      state: state.kind,
      final: state.final,
      success: state.success,
      evidence: buildSubmissionEvidence(task, state),
      message: state.message || "薪火已确认任务提交"
    };
  }

  function inspectCurrentTask(expectedTask = {}) {
    const unknown = (message, loading = false) => ({ ok: false, inspectionState: "unknown", message,
      ...(loading ? { inspectionLoading: true } : {}) });
    if (claimOperation) return unknown("接单操作仍在进行，保留订单等待结果");
    const paths = [expectedTask.detailPath, expectedTask.claimedDetailPath, expectedTask.taskKey]
      .filter((value) => value !== undefined && value !== "").map((value) => String(value).trim());
    if (!paths.length || !/^\/tasks\/[^/?#]+$/.test(paths[0])
        || paths.some((value) => value !== paths[0]) || location.pathname !== paths[0]) {
      return unknown("订单详情身份不匹配，保留原订单");
    }
    const panels = Array.from(document.querySelectorAll("aside.reward-panel, [data-task-reward-panel], [data-reward-panel]")).filter(isOfficialElementVisible);
    if (panels.length > 1) return unknown("存在多个订单面板，不能确认领取状态");
    const targetMatch = getOfficialTweetMatch(expectedTask.tweetUrl);
    if (targetMatch === "different") return unknown("订单目标推文身份不匹配");
    if (!["complete", "interactive"].includes(document.readyState)) return unknown("订单页面尚未加载完成", true);
    if (!panels.length) return unknown("订单面板尚未加载", true);
    const panel = panels[0];
    const nodes = [panel, ...panel.querySelectorAll("*")].filter(isOfficialElementVisible);
    if (nodes.some((node) => node.getAttribute("aria-busy") === "true"
        || /加载中|正在加载|载入中/.test(normalize(node.innerText || "")))) {
      return unknown("订单面板仍在加载，保留原订单", true);
    }
    if (targetMatch !== "matched") return unknown("订单目标推文尚未加载，不能确认原订单");
    const officialState = getSubmissionState();
    const buttons = Array.from(panel.querySelectorAll("button, [role=\"button\"]")).filter(isOfficialElementVisible);
    const active = buttons.some((button) => /^(?:提交并使用 X API 核验|放弃订单)$/.test(normalize(button.innerText || "")));
    const unclaimed = buttons.some((button) => /^接取(?:评论(?:\+点赞)?|点赞|互动)?任务$/.test(normalize(button.innerText || ""))
      && !button.disabled && button.getAttribute("aria-disabled") !== "true");
    if (officialState?.kind === "unknown" || (unclaimed && active)) {
      return unknown("订单控件与官方状态尚不一致，保留原订单");
    }
    const inspectionState = ({ confirmed: "completed", pending: "claimed", failed: "failed" })[officialState?.kind]
      || (active ? "claimed" : unclaimed ? "unclaimed" : "unknown");
    if (inspectionState === "unknown") return unknown("官网未给出明确领取状态，缺少控件或席位汇总不能证明未接单");
    const claimed = inspectionState === "claimed" || inspectionState === "completed";
    return {
      ok: true,
      inspectionState,
      claimed,
      task: { ...expectedTask, platform: "xinhuo", source: "xinhuo_interrupted_recovery",
        taskKey: paths[0], detailPath: paths[0], tweetUrl: expectedTask.tweetUrl, claimed, officialState },
      message: officialState?.message || (claimed ? "官网仍显示本单已领取，继续保留订单" : "官网明确显示本单可接取，未执行接单")
    };
  }

  function buildSubmissionEvidence(task, state) {
    return {
      platform: "xinhuo",
      runId: activeRunId,
      taskKey: String(task?.taskKey || task?.detailPath || location.pathname),
      detailPath: location.pathname,
      tweetUrl: String(task?.tweetUrl || ""),
      state: state?.kind || "",
      success: state?.success !== false,
      message: state?.message || "",
      observedAt: new Date().toISOString()
    };
  }

  function getSubmissionResultText() {
    const text = getCurrentTaskDetailText();
    const state = getSubmissionState(text);
    return state?.message || "";
  }

  function getSubmissionState(text = "", { strict = !text } = {}) {
    const values = (text || (typeof getCurrentTaskDetailText === "function" ? getCurrentTaskDetailText({ includeControls: true }) : "")).split("\n").map(normalize);
    const states = new Map();
    const ambiguous = { kind: "unknown", final: false, message: "薪火核验状态不明或有冲突" };
    for (const value of values) {
      if (/^(?:核验成功|任务通过|奖励已到账|已到账奖励|该任务已完成|任务核验已通过，奖励已结算)[。！!]?$/u.test(value)) {
        states.set("confirmed", { kind: "confirmed", final: true, success: true, message: `薪火状态已更新：${value}` });
      } else if (/^(?:待复核|审核中|核验中|提交成功|已提交任务|任务已提交|提交完成|平台处理中|任务核验已提交，等待平台处理|任务已提交，等待系统按计划核验|自动核验未能确认，现已转人工复核|X API 补验已结束，未能自动确认，现已转人工复核|已提交，等待平台核验(?:；未能确认将转人工复核)?)[。！!]?$/u.test(value)) {
        states.set("pending", { kind: "pending", final: false, message: `薪火状态已更新：${value}` });
      } else if (/^(?:订单已取消|任务已取消|任务已过期|订单已过期|任务已失效|任务已超时取消，名额已释放)[。！!]?$/u.test(value)) {
        states.set("failed", { kind: "failed", final: true, success: false, message: `薪火状态已更新：${value}` });
      } else if (/^(?:核验失败|任务未通过|任务失败)[。！!]?$/u.test(value)) {
        states.set("unknown", strict ? ambiguous : { kind: "failed", final: true, success: false, message: `薪火状态已更新：${value}` });
      } else if (value === "存在多个订单面板") {
        states.set("unknown", ambiguous);
      }
    }
    const state = states.values().next().value || null;
    const contradictoryControl = strict && state && (values.includes("订单控件：可接取")
      || (state.final && values.includes("订单控件：进行中")));
    return states.size > 1 || contradictoryControl ? ambiguous : state;
  }

  function findVerificationButton() {
    const panels = Array.from(document.querySelectorAll("aside.reward-panel, [data-task-reward-panel], [data-reward-panel]")).filter(isOfficialElementVisible);
    if (panels.length !== 1) return null;
    const buttons = Array.from(panels[0].querySelectorAll("button, [role=\"button\"]"))
      .filter((node) => isOfficialElementVisible(node) && normalize(node.innerText || "") === "提交并使用 X API 核验"
        && !node.disabled && node.getAttribute("aria-disabled") !== "true");
    return buttons.length === 1 ? buttons[0] : null;
  }

  function hasVerificationBeenSubmitted(taskPath) {
    if (location.pathname !== taskPath) return false;
    if (getSubmissionState()?.final || getSubmissionState()?.kind === "pending") return true;
    const text = getCurrentTaskDetailText();
    return !findVerificationButton() && /已提交任务|任务已提交|提交完成|平台处理中/.test(text);
  }

  function getCurrentTaskDetailText({ includeControls = false } = {}) {
    if (!/^\/tasks\/[^/?#]+$/.test(location.pathname)) return "";
    const selector = "aside.reward-panel, [data-task-reward-panel], [data-reward-panel]";
    const visible = typeof isOfficialElementVisible === "function" ? isOfficialElementVisible : (element) => {
      for (let node = element; node; node = node.parentElement) {
        const rect = node.getBoundingClientRect?.();
        const style = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
        if (node.hidden || node.getAttribute?.("aria-hidden") === "true" || (rect && (rect.width <= 0 || rect.height <= 0))
            || style?.display === "none" || /^(hidden|collapse)$/.test(style?.visibility || "") || style?.opacity === "0") return false;
      }
      return true;
    };
    const panels = Array.from(document.querySelectorAll?.(selector) ?? [document.querySelector(selector)].filter(Boolean)).filter(visible);
    if (panels.length > 1) return "存在多个订单面板";
    const panel = panels[0];
    if (!panel) return "";
    const values = Array.from(panel.querySelectorAll(".reward-label,.message,.reviewing,.approved,.rejected,[role='status'],p,span,div"))
      .filter(visible)
      .map((node) => normalize(node.innerText || ""))
      .filter((text) => text && text.length <= 160)
      .filter((text, index, values) => values.indexOf(text) === index);
    if (includeControls) {
      const buttons = Array.from(panel.querySelectorAll("button, [role=\"button\"]")).filter(visible);
      for (const button of buttons) {
        const label = normalize(button.innerText || "");
        if (/^(?:提交并使用 X API 核验|放弃订单)$/.test(label)) values.push("订单控件：进行中");
        if (/^接取(?:评论(?:\+点赞)?|点赞|互动)?任务$/.test(label)
            && !button.disabled && button.getAttribute?.("aria-disabled") !== "true") values.push("订单控件：可接取");
      }
    }
    return values.join("\n");
  }

  function findClaimButton() {
    return Array.from(document.querySelectorAll("button"))
      .find((node) => /接取(?:评论|点赞|互动)?.*任务/.test(normalize(node.innerText || "")) && !node.disabled) || null;
  }

  function findClaimRiskConfirmButton() {
    return Array.from(document.querySelectorAll("button, [role=\"button\"]"))
      .find((node) => /我已了解.*继续接取|继续接取/.test(normalize(node.innerText || "")) && !node.disabled) || null;
  }

  function hasAlreadyClaimed() {
    return /提交并使用 X API 核验|放弃订单/.test(normalize(document.body.innerText || ""));
  }

  async function waitForClaimOutcome(settings, runId) {
    const timeoutMs = Math.max(15000, Number(settings.lockSeatTimeoutMs) || 60000);
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      assertActive(runId);
      if (hasAlreadyClaimed()) return { claimed: true, reason: "" };
      const reason = getClaimFailureReason();
      if (reason) return { claimed: false, reason };
      await wait(250);
    }
    throw new Error("接取后未确认锁定结果，保留订单保护，不能自动重接");
  }

  function getClaimFailureReason() {
    const text = normalize(document.body.innerText || "");
    const match = text.match(/接取失败[:：]?[^。！？\n]*|这个时段的名额刚被其他用户接取|下一个名额尚未释放|等待\s*\d+\s*秒释放下一个席位|当前等级不可接取|当前等级无席位|无席位|任务已满/);
    return match ? match[0] : "";
  }

  async function ensureTasksPage(settings) {
    const runId = activeRunId;
    assertActive(runId);
    const isTaskDetail = /^\/tasks\/[^/?#]+/.test(location.pathname);
    if (isTaskDetail && hasAlreadyClaimed()) return;
    if (location.pathname !== "/tasks") location.href = "https://xinhuo123.com/tasks";
    await waitFor(() => location.pathname === "/tasks", Math.max(10000, Number(settings.lockSeatTimeoutMs) || 60000), "等待薪火任务广场超时");
    assertActive(runId);
    await waitFor(() => findMarketplaceTaskAnchors().length > 0 || /暂无|共\s*\d+\s*个任务/.test(document.body.innerText || ""), 15000, "薪火任务列表未加载");
  }

  function parseBounty(text) {
    const match = normalize(text).match(/([0-9]+(?:\.[0-9]+)?)\s*KX\b/i);
    return match ? Number(match[1]) : 0;
  }

  function parseCooldownMs(text) {
    const value = normalize(text);
    const match = value.match(/等待\s*(\d+)\s*秒/);
    if (match) return Number(match[1]) * 1000;
    const clock = value.match(/(\d{1,2}):(\d{2})/);
    return clock ? (Number(clock[1]) * 60 + Number(clock[2])) * 1000 : 0;
  }

  function extractUnavailableReason(text) {
    return (text.match(/接取失败[:：]?[^。！？\n]*|这个时段的名额刚被其他用户接取|下一个名额尚未释放|等待\s*\d+\s*秒释放下一个席位|当前等级不可接取|当前等级无席位|无席位|任务已满/) || ["任务状态不允许接取"])[0];
  }

  function report(text, level = "info", phase = "") {
    // The debug panel labels every entry by page phase; derive a real one from
    // the URL instead of stamping a constant "xinhuo" on all logs.
    const resolved = phase
      || (/^\/tasks\/[^/?#]+/.test(location.pathname) ? "detail" : (location.pathname === "/tasks" ? "marketplace" : "xinhuo"));
    if (!isCurrentInstance() || !activeRunId || cancelledRunIds.has(activeRunId)) return;
    void contextRuntime.sendMessage({ type: "CONTENT_LOG", runId: activeRunId, level, text, page: { phase: resolved } }).catch(() => {});
  }

  function assertActive(runId) {
    if (!isCurrentInstance()) throw new Error("薪火页面脚本已失效或被替换");
    if (!runId || cancelledRunIds.has(runId) || runId !== activeRunId) throw new Error("薪火流程已停止");
  }

  function normalize(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function formatDuration(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return seconds >= 60 ? `${Math.floor(seconds / 60)}分${seconds % 60}秒` : `${seconds}秒`;
  }

  function wait(ms) {
    const runId = activeRunId;
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        try { assertActive(runId); } catch (error) { reject(error); return; }
        if (Date.now() - started >= ms) { resolve(); return; }
        setTimeout(tick, Math.min(250, ms - (Date.now() - started)));
      };
      tick();
    });
  }

  async function waitFor(predicate, timeoutMs, message) {
    const runId = activeRunId;
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      assertActive(runId);
      if (predicate()) return true;
      await wait(250);
      assertActive(runId);
    }
    throw new Error(message);
  }
})();

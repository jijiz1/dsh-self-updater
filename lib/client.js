window.__ModuleLoader__.load({
  id: "dsh-self-updater",
  factory: () => {
    var module = { exports: {} }
    var exports = module.exports

    var root = null
    var styleTag = null
    var opened = false
    var animateOpen = false
    var busy = false
    var updaterState = null
    var updaterStateSignature = ""
    var errorMessage = ""
    var pollTimer = null

    function escapeHtml(value) {
      return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;")
    }

    async function api(path) {
      var response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      })
      var body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error || `请求失败 (${response.status})`)
      return body
    }

    function shortVersion(value) {
      if (!value) return "…"
      return value.replace(/^0\./, "v0.")
    }

    function icon(name) {
      var icons = {
        box: '<svg viewBox="0 0 24 24"><path d="m4 7 8-4 8 4-8 4-8-4Z"/><path d="m4 7 8 4 8-4v10l-8 4-8-4V7Zm8 4v10"/></svg>',
        refresh: '<svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M18.5 12a7 7 0 0 0-12-4.8L4 9m2 6a7 7 0 0 0 12 1.8L20 15"/></svg>',
        close: '<svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg>',
        arrow: '<svg viewBox="0 0 24 24"><path d="M12 3v14m0 0 5-5m-5 5-5-5M5 21h14"/></svg>',
        check: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.2 4.2L19 7"/></svg>',
        shield: '<svg viewBox="0 0 24 24"><path d="M12 3 5 6v5c0 4.6 2.8 8 7 10 4.2-2 7-5.4 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></svg>'
      }
      return icons[name] || ""
    }

    function statusMeta() {
      var status = updaterState?.status || "idle"
      var table = {
        idle: ["idle", "尚未检查"],
        checking: ["working", "检查中"],
        available: ["available", "有新版本"],
        "up-to-date": ["ok", "已是最新"],
        updating: ["working", "更新中"],
        succeeded: ["ok", "更新完成"],
        failed: ["error", "操作失败"],
        restarting: ["working", "重启中"]
      }
      return table[status] || ["idle", status]
    }

    function logsHtml() {
      var logs = updaterState?.logs || []
      if (logs.length === 0) return ""
      return `<details class="su-logs" ${updaterState.status === "failed" ? "open" : ""}><summary>查看运行日志</summary><pre>${logs.map(escapeHtml).join("\n")}</pre></details>`
    }

    function formatBytes(value) {
      var bytes = Math.max(0, Number(value) || 0)
      if (bytes < 1024) return `${Math.round(bytes)} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
      return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
    }

    function formatDuration(value) {
      var seconds = Math.max(0, Math.floor((Number(value) || 0) / 1000))
      var minutes = Math.floor(seconds / 60)
      var remainder = seconds % 60
      return minutes > 0 ? `${minutes}分 ${remainder}秒` : `${remainder}秒`
    }

    function stagesHtml() {
      var stages = ["查询版本", "解析依赖", "下载", "安装", "校验重启"]
      var active = updaterState.stageIndex || 0
      return `<div class="su-stages">${stages.map((label, index) => {
        var number = index + 1
        var stateClass = number < active ? "is-done" : number === active ? "is-active" : ""
        return `<div class="${stateClass}"><i>${number < active ? "✓" : number}</i><span>${label}</span></div>`
      }).join("")}</div>`
    }

    function telemetryHtml() {
      if (!updaterState.startedAt) return ""
      var speed = updaterState.downloadSpeedBps > 0
        ? `${formatBytes(updaterState.downloadSpeedBps)}/s`
        : updaterState.cacheHitCount > 0 ? "缓存命中" : "等待数据"
      return `<div class="su-telemetry">
        <div><span>当前步骤</span><strong>${escapeHtml(updaterState.currentOperation || updaterState.message)}</strong></div>
        <div><span>已用时间</span><strong>${formatDuration(updaterState.elapsedMs)}</strong></div>
        <div><span>下载速度</span><strong>${escapeHtml(speed)}</strong></div>
        <div><span>下载增量</span><strong>${formatBytes(updaterState.downloadBytes)}</strong></div>
        <div><span>网络请求</span><strong>${updaterState.networkFetchCount || 0}</strong></div>
        <div><span>缓存命中</span><strong>${updaterState.cacheHitCount || 0}</strong></div>
      </div>`
    }

    function panelHtml() {
      if (!updaterState) return '<div class="su-loading"><i></i><span>正在读取版本…</span></div>'
      var meta = statusMeta()
      var current = updaterState.currentVersion
      var latest = updaterState.latestVersion
      var available = updaterState.updateAvailable === true
      var working = updaterState.status === "checking" || updaterState.status === "updating" || updaterState.status === "restarting"
      var actionText = available ? "一键更新并重启" : updaterState.status === "failed" ? "重新检查" : "当前已是最新版"
      return `
        <div class="su-status-row"><span class="su-state ${meta[0]}"><i></i>${meta[1]}</span><button class="su-icon" data-action="check" type="button" aria-label="重新检查" ${working ? "disabled" : ""}>${icon("refresh")}</button></div>
        <div class="su-versions">
          <div><span>当前版本</span><strong>${escapeHtml(current)}</strong></div>
          <span class="su-version-arrow">→</span>
          <div><span>npm latest</span><strong class="${available ? "is-new" : ""}">${escapeHtml(latest || "待检查")}</strong></div>
        </div>
        <div class="su-message">${escapeHtml(updaterState.message)}</div>
        ${working || updaterState.startedAt ? stagesHtml() : ""}
        ${working ? `<div class="su-progress-head"><span>阶段进度</span><b>${Math.round(updaterState.progress || 0)}%</b></div><div class="su-progress"><i style="width:${Math.max(4, updaterState.progress || 0)}%"></i></div>` : ""}
        ${telemetryHtml()}
        ${errorMessage ? `<div class="su-error">${escapeHtml(errorMessage)}</div>` : ""}
        <button class="su-primary" data-action="update" type="button" ${!available || working || busy ? "disabled" : ""}>${icon(available ? "arrow" : "check")}<span>${working ? "请稍候…" : actionText}</span></button>
        <div class="su-safety">${icon("shield")}<span>仅更新 <b>@deepseek-ai/dsh</b>；会话、设置和插件不会删除</span></div>
        ${logsHtml()}`
    }

    function render() {
      if (!root) return
      var meta = statusMeta()
      var version = updaterState?.currentVersion
      var badge = updaterState?.updateAvailable ? "NEW" : shortVersion(version)
      root.className = `su-root ${opened ? "is-open" : ""} ${opened && animateOpen ? "is-opening" : ""}`
      root.innerHTML = `
        <button class="su-pill ${meta[0]}" data-action="toggle" type="button" aria-label="DSH 版本更新">
          <span class="su-pill-icon">${icon("box")}</span>
          <span><small>DSH</small><strong>${escapeHtml(badge)}</strong></span>
          <i class="su-dot"></i>
        </button>
        <section class="su-panel" aria-label="DSH 一键更新">
          <header><div><span class="su-brand">${icon("box")}</span><div><strong>DSH Self Updater</strong><small>安全检查 · 精确版本 · 自动重启</small></div></div><button class="su-icon" data-action="toggle" type="button" aria-label="关闭">${icon("close")}</button></header>
          <main>${panelHtml()}</main>
        </section>`
      if (animateOpen) {
        animateOpen = false
        window.requestAnimationFrame(() => root && root.classList.remove("is-opening"))
      }
    }

    async function loadState() {
      try {
        updaterState = await api("/dsh-updater/state")
        updaterStateSignature = JSON.stringify(updaterState)
        errorMessage = ""
      } catch (error) {
        errorMessage = error?.message || String(error)
      }
      render()
    }

    async function checkForUpdate() {
      if (busy) return
      busy = true
      errorMessage = ""
      try {
        updaterState = await api("/dsh-updater/check")
        updaterStateSignature = JSON.stringify(updaterState)
      } catch (error) {
        errorMessage = error?.message || String(error)
        await loadState()
      } finally {
        busy = false
        render()
      }
    }

    function stopPolling() {
      if (pollTimer) window.clearTimeout(pollTimer)
      pollTimer = null
    }

    async function pollUpdate() {
      stopPolling()
      try {
        var nextState = await api("/dsh-updater/state")
        var nextSignature = JSON.stringify(nextState)
        var changed = nextSignature !== updaterStateSignature
        updaterState = nextState
        updaterStateSignature = nextSignature
        if (changed) render()
        if (updaterState.status === "succeeded") {
          await new Promise((resolve) => setTimeout(resolve, 900))
          await api("/dsh-updater/restart")
          updaterState.status = "restarting"
          updaterState.message = "新版本已安装，正在重启 DSH…"
          render()
          waitForRestart(updaterState.currentVersion)
          return
        }
        if (updaterState.status === "failed" || updaterState.status === "up-to-date") {
          busy = false
          render()
          return
        }
        pollTimer = window.setTimeout(pollUpdate, 800)
      } catch (error) {
        errorMessage = error?.message || String(error)
        busy = false
        render()
      }
    }

    async function waitForRestart(targetVersion) {
      stopPolling()
      var deadline = Date.now() + 45_000
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 900))
        try {
          var next = await api("/dsh-updater/state")
          if (next.currentVersion === targetVersion) {
            window.location.reload()
            return
          }
        } catch {}
      }
      busy = false
      errorMessage = "DSH 已更新，但自动重启超时。请手动重新启动 dsh web。"
      render()
    }

    async function oneClickUpdate() {
      if (busy || !updaterState?.updateAvailable) return
      busy = true
      errorMessage = ""
      try {
        updaterState = await api("/dsh-updater/update")
        updaterStateSignature = JSON.stringify(updaterState)
        render()
        pollUpdate()
      } catch (error) {
        busy = false
        errorMessage = error?.message || String(error)
        render()
      }
    }

    function onClick(event) {
      var target = event.target.closest("[data-action]")
      if (!target || !root.contains(target)) return
      var action = target.dataset.action
      if (action === "toggle") {
        if (!opened) animateOpen = true
        opened = !opened
        render()
      } else if (action === "check") {
        checkForUpdate()
      } else if (action === "update") {
        oneClickUpdate()
      }
    }

    function css() {
      return `
      #dsh-self-updater{position:fixed;z-index:9996;top:72px;right:18px;color:#edf4ff;font-family:Inter,"SF Pro Display","PingFang SC","Microsoft YaHei",sans-serif;font-size:12px;line-height:1.45;filter:drop-shadow(0 16px 32px rgba(5,12,28,.28))}
      #dsh-self-updater *{box-sizing:border-box}#dsh-self-updater button{font:inherit}#dsh-self-updater svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
      .su-pill{display:flex;height:44px;align-items:center;gap:8px;padding:5px 10px 5px 6px;border:1px solid rgba(255,255,255,.16);border-radius:15px;color:#fff;background:linear-gradient(145deg,#14243f,#21375d);box-shadow:0 8px 24px rgba(5,13,31,.3),inset 0 1px rgba(255,255,255,.1);cursor:pointer}.su-pill:hover{transform:translateY(-1px)}.su-pill-icon{display:grid;width:32px;height:32px;place-items:center;border-radius:10px;color:#bcd0ff;background:rgba(255,255,255,.08)}.su-pill>span:nth-child(2){display:flex;min-width:42px;flex-direction:column;align-items:flex-start}.su-pill small{color:rgba(255,255,255,.52);font-size:8px;line-height:10px}.su-pill strong{font-size:11px;line-height:14px}.su-dot{width:7px;height:7px;border-radius:50%;background:#8ca1bd;box-shadow:0 0 0 3px rgba(140,161,189,.12)}.su-pill.available .su-dot{background:#d9ff75;box-shadow:0 0 0 3px rgba(217,255,117,.14);animation:su-pulse 1.6s infinite}.su-pill.working .su-dot{background:#77caff;animation:su-pulse 1s infinite}.su-pill.error .su-dot{background:#ff8c91}@keyframes su-pulse{50%{transform:scale(.72);opacity:.55}}
      .su-panel{display:none;width:min(360px,calc(100vw - 24px));overflow:hidden;border:1px solid rgba(255,255,255,.16);border-radius:22px;background:linear-gradient(145deg,rgba(15,27,49,.98),rgba(21,39,69,.98));box-shadow:0 26px 62px rgba(4,10,25,.42),inset 0 1px rgba(255,255,255,.1);backdrop-filter:blur(20px)}.is-open .su-pill{display:none}.is-open .su-panel{display:block}.is-open.is-opening .su-panel{animation:su-in .18s ease-out}@keyframes su-in{from{opacity:0;transform:translateY(-5px) scale(.985)}to{opacity:1;transform:none}}
      .su-panel header{display:flex;align-items:center;justify-content:space-between;padding:15px 16px 12px;border-bottom:1px solid rgba(255,255,255,.07)}.su-panel header>div{display:flex;align-items:center;gap:9px}.su-panel header>div>div{display:flex;flex-direction:column}.su-panel header strong{font-size:13px}.su-panel header small{color:rgba(226,237,255,.55);font-size:9px}.su-brand{display:grid;width:34px;height:34px;place-items:center;border-radius:11px;color:#192d25;background:linear-gradient(145deg,#d9ff75,#8ee9cf)}.su-icon{display:grid;width:30px;height:30px;padding:0;place-items:center;border:0;border-radius:9px;color:rgba(255,255,255,.7);background:rgba(255,255,255,.06);cursor:pointer}.su-icon:hover{color:#fff;background:rgba(255,255,255,.11)}.su-icon:disabled{opacity:.45;cursor:wait}.su-panel main{padding:15px 16px 16px}.su-status-row{display:flex;align-items:center;justify-content:space-between}.su-state{display:flex;align-items:center;gap:6px;color:rgba(235,242,255,.72);font-size:10px}.su-state i{width:7px;height:7px;border-radius:50%;background:#91a2bb}.su-state.available i{background:#d9ff75}.su-state.ok i{background:#8fe7c7}.su-state.working i{background:#75caff;animation:su-pulse 1s infinite}.su-state.error i{background:#ff858d}
      .su-versions{display:grid;grid-template-columns:1fr 24px 1fr;align-items:center;gap:6px;margin:13px 0;padding:12px;border:1px solid rgba(255,255,255,.09);border-radius:14px;background:rgba(5,12,27,.18)}.su-versions>div{display:flex;min-width:0;flex-direction:column}.su-versions span{color:rgba(225,236,255,.5);font-size:9px}.su-versions strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}.su-versions strong.is-new{color:#d9ff75}.su-version-arrow{text-align:center;font-size:15px!important}.su-message{min-height:18px;color:rgba(236,243,255,.72);font-size:10px}.su-progress{height:6px;margin:8px 0 11px;overflow:hidden;border-radius:9px;background:rgba(255,255,255,.08)}.su-progress i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#76caff,#d9ff75);transition:width .3s ease}.su-error{margin:8px 0;padding:8px 9px;border:1px solid rgba(255,116,125,.24);border-radius:10px;color:#ffc2c5;background:rgba(255,85,96,.08);font-size:9px}
      .su-stages{display:grid;grid-template-columns:repeat(5,1fr);gap:3px;margin:10px 0}.su-stages>div{position:relative;display:flex;min-width:0;align-items:center;flex-direction:column;gap:4px;color:rgba(225,236,255,.34);font-size:7px;text-align:center}.su-stages>div:not(:last-child)::after{content:"";position:absolute;top:9px;left:64%;width:72%;height:1px;background:rgba(255,255,255,.1)}.su-stages i{position:relative;z-index:1;display:grid;width:19px;height:19px;place-items:center;border:1px solid rgba(255,255,255,.13);border-radius:50%;background:#172944;font:8px/1 Inter,sans-serif}.su-stages .is-active{color:#d9ff75}.su-stages .is-active i{border-color:rgba(217,255,117,.55);box-shadow:0 0 0 3px rgba(217,255,117,.08)}.su-stages .is-done{color:#8fe7c7}.su-stages .is-done i{border-color:#8fe7c7;color:#17352d;background:#8fe7c7}.su-stages .is-done::after{background:rgba(143,231,199,.45)!important}.su-progress-head{display:flex;align-items:center;justify-content:space-between;margin-top:8px;color:rgba(226,237,255,.52);font-size:8px}.su-progress-head b{color:#cfe2ff}.su-telemetry{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin:10px 0}.su-telemetry>div{display:flex;min-width:0;flex-direction:column;gap:2px;padding:7px 8px;border:1px solid rgba(255,255,255,.07);border-radius:9px;background:rgba(5,12,27,.15)}.su-telemetry span{color:rgba(225,236,255,.42);font-size:7px}.su-telemetry strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#e8f1ff;font-size:9px}.su-telemetry>div:first-child{grid-column:1/-1}.su-telemetry>div:first-child strong{color:#bfe0ff}
      .su-primary{display:flex;width:100%;height:39px;align-items:center;justify-content:center;gap:7px;margin-top:10px;border:0;border-radius:12px;color:#173022;background:linear-gradient(135deg,#d9ff75,#8ee9cf);font-weight:700;cursor:pointer}.su-primary:hover:not(:disabled){filter:brightness(1.04)}.su-primary:disabled{color:rgba(255,255,255,.45);background:rgba(255,255,255,.08);cursor:not-allowed}.su-safety{display:flex;align-items:flex-start;gap:6px;margin-top:10px;color:rgba(226,237,255,.48);font-size:8px}.su-safety svg{width:13px;height:13px;flex:none}.su-safety b{color:rgba(235,244,255,.7)}.su-logs{margin-top:10px;border-top:1px solid rgba(255,255,255,.07);padding-top:8px}.su-logs summary{color:rgba(229,239,255,.55);font-size:9px;cursor:pointer}.su-logs pre{max-height:120px;overflow:auto;margin:7px 0 0;padding:8px;border-radius:9px;color:#b9cae6;background:rgba(3,8,19,.3);font:8px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap}.su-loading{display:flex;min-height:130px;align-items:center;justify-content:center;flex-direction:column;gap:9px;color:rgba(230,239,255,.6)}.su-loading i{width:22px;height:22px;border:2px solid rgba(255,255,255,.15);border-top-color:#d9ff75;border-radius:50%;animation:su-spin .7s linear infinite}@keyframes su-spin{to{transform:rotate(360deg)}}
      @media(max-width:600px){#dsh-self-updater{top:64px;right:12px}.su-panel{width:calc(100vw - 24px)}}@media(prefers-reduced-motion:reduce){#dsh-self-updater *{animation:none!important;transition:none!important}}
      `
    }

    function mount() {
      document.getElementById("dsh-self-updater")?.remove()
      document.querySelector('style[data-plugin-css="dsh-self-updater"]')?.remove()
      styleTag = document.createElement("style")
      styleTag.dataset.pluginCss = "dsh-self-updater"
      styleTag.textContent = css()
      document.head.appendChild(styleTag)
      root = document.createElement("div")
      root.id = "dsh-self-updater"
      document.body.appendChild(root)
      root.addEventListener("click", onClick)
      render()
      loadState().then(() => checkForUpdate())
    }

    function unmount() {
      stopPolling()
      root?.remove()
      styleTag?.remove()
      root = null
      styleTag = null
    }

    function apply(ctx) {
      mount()
      if (typeof ctx.effect === "function") ctx.effect(() => unmount, "self-updater: version pill")
    }

    exports.apply = apply
    exports.inject = []
    return module.exports
  }
})

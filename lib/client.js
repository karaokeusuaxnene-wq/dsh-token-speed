window.__ModuleLoader__.load({
  id: "dsh-token-speed",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    "use strict";

    var React = require("react");
    var h = React.createElement;

    var PLUGIN_ID = "dsh-token-speed";
    var CSS_ID = "dsh-token-speed-css";
    var POS_KEY = "dsh-token-speed:pos";
    var GAP = 8;
    var SEAT_TOP_RATIO = 0.32;
    var SAMPLE_MS = 200;
    var WINDOW_MS = 1000;
    /* The estimate below is already expressed in tokens, so the correction starts
       neutral and is taught by settled steps. */
    var DEFAULT_CALIBRATION = 1;
    /* Floor for the window denominator (ms): three sampling ticks. Chunks arrive in
       same-millisecond bursts, so a window that has only just started would otherwise
       divide one burst by a tick and read several times too high. */
    var MIN_SPAN_MS = 600;
    /* Silence after which the reading is zero rather than the last value seen. It is
       deliberately generous: real streams pause for a few hundred milliseconds between
       batches, and blanking on those made the reading look ~20% low because the pauses
       were averaged into what the eye saw over a step. The window is anchored on the last
       arrival instead (see below), so holding the figure through a pause is honest. */
    var IDLE_MS = 1500;

    var CSS = [
      ".tsx-pill{position:fixed;z-index:32;display:inline-flex;align-items:center;gap:8px;height:26px;padding:0 12px;font-size:12.5px;line-height:24px;font-variant-numeric:tabular-nums;border-radius:999px;border:1px solid rgba(127,127,127,.45);background:rgba(127,127,127,.2);color:inherit;user-select:none;-webkit-user-select:none;white-space:nowrap;cursor:grab;touch-action:none;transition:opacity .18s ease,background .18s ease,border-color .18s ease;box-shadow:0 2px 8px rgba(0,0,0,.1)}",
      ".tsx-pill[data-dragging]{cursor:grabbing}",
      ".tsx-pill[data-idle]{opacity:.85}",
      ".tsx-dot{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.3;flex:none;transform:scale(1)}",
      ".tsx-pill[data-token-speed-running]{border-color:rgba(49,162,76,.55);background:rgba(49,162,76,.15)}",
      ".tsx-pill[data-token-speed-running] .tsx-dot{opacity:1;background:#31a24c;animation:tsxPulse 1.1s ease-in-out infinite}",
      "@keyframes tsxPulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1.15)}}",
      ".tsx-tps{font-weight:600;letter-spacing:.2px}",
      ".tsx-pill[data-token-speed-mode=\"step\"] .tsx-tps::after{content:\"\u5747\";font-size:9px;font-weight:500;opacity:.6;margin-left:2px;vertical-align:super}",
      ".tsx-pill{cursor:grab}",
      ".tsx-tps[data-zero]{opacity:.5;font-weight:500}",
      ".tsx-meta{opacity:.5;font-size:10.5px}",
      ".tsx-spark{display:flex;align-items:center;opacity:.9}"
    ].join("\n");

    function injectCss() {
      if (typeof document === "undefined") return;
      if (document.querySelector('style[data-plugin-css="' + CSS_ID + '"]') !== null) return;
      var style = document.createElement("style");
      style.dataset.plugin = PLUGIN_ID;
      style.dataset.pluginCss = CSS_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }

    function loadPos() {
      try {
        var raw = window.localStorage.getItem(POS_KEY);
        if (raw === null) return null;
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed.left === "number" && typeof parsed.top === "number") {
          return { left: parsed.left, top: parsed.top };
        }
      } catch (error) {
        /* a corrupt store just means "use the default seat" */
      }
      return null;
    }

    function savePos(pos) {
      try {
        if (pos === null) window.localStorage.removeItem(POS_KEY);
        else window.localStorage.setItem(POS_KEY, JSON.stringify(pos));
      } catch (error) {
        /* keep the in-memory position even if it cannot be persisted */
      }
    }

    /** The network-traffic pill this plugin docks against, if it is mounted. */
    function netPillRect() {
      if (typeof document === "undefined") return null;
      var nodes = document.querySelectorAll("[data-net-traffic-pill]");
      for (var index = 0; index < nodes.length; index += 1) {
        var rect = nodes[index].getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return rect;
      }
      return null;
    }

    function isTokenDelta(chunk) {
      if (chunk === null || typeof chunk !== "object") return false;
      var type = chunk.type;
      if (type === "text-delta" || type === "reasoning-delta") {
        return typeof chunk.text === "string" && chunk.text.length > 0;
      }
      if (type === "tool-call-delta") {
        if (typeof chunk.argumentsDelta === "string" && chunk.argumentsDelta.length > 0) return true;
        return chunk.name !== undefined && chunk.name !== null;
      }
      return false;
    }

    function Sparkline(props) {
      var points = props.points;
      var width = 42;
      var height = 13;
      if (points.length < 2) {
        return h("span", { className: "tsx-spark", style: { opacity: 0.28, letterSpacing: 1 } }, "\u00b7\u00b7\u00b7");
      }
      var max = 1;
      for (var i = 0; i < points.length; i += 1) if (points[i] > max) max = points[i];
      var step = width / (points.length - 1);
      var coords = [];
      for (var j = 0; j < points.length; j += 1) {
        var ratio = Math.max(0, points[j]) / max;
        var y = height - Math.max(1, ratio * (height - 3)) - 1.5;
        coords.push((j * step).toFixed(2) + "," + y.toFixed(2));
      }
      return h(
        "span",
        { className: "tsx-spark" },
        h(
          "svg",
          {
            width: width,
            height: height,
            viewBox: "0 0 " + width + " " + height,
            preserveAspectRatio: "none",
            "aria-hidden": "true",
            style: { display: "block", overflow: "visible" },
          },
          h("polyline", {
            points: coords.join(" "),
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 1.4,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            "vector-effect": "non-scaling-stroke",
          }),
        ),
      );
    }

    function formatRate(value) {
      if (!Number.isFinite(value) || value <= 0) return "0.0";
      if (value >= 1000) return Math.round(value).toString();
      if (value >= 100) return value.toFixed(0);
      return value.toFixed(1);
    }

    /** Tokens carried by a piece of streamed text. The provider reports real output
     tokens only when the step settles, so until then the reading is an estimate —
     but a width-aware one: four ASCII characters make about a token while one CJK
     character makes more than half of one, so plain character counts over-report
     Chinese and under-report English. */
    function estimateTokens(text) {
      if (typeof text !== "string" || text.length === 0) return 0;
      var ascii = 0;
      var wide = 0;
      for (var i = 0; i < text.length; i += 1) {
        if (text.charCodeAt(i) < 0x80) ascii += 1;
        else wide += 1;
      }
      return ascii / 4 + wide * 0.6;
    }

    /** Estimated tokens carried by one token delta. */
    function deltaTokens(chunk) {
      if (chunk === null || typeof chunk !== "object") return 0;
      if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") {
        return estimateTokens(chunk.text);
      }
      if (chunk.type === "tool-call-delta") {
        return estimateTokens(chunk.argumentsDelta) + estimateTokens(chunk.name);
      }
      return 0;
    }

    /** Reads the newest assistant stream off the busiest open session. */
    function readStream(ctx) {
      var sessions = ctx === undefined ? undefined : ctx.sessions;
      if (sessions === undefined || sessions === null) return null;
      var list = sessions.list === undefined ? undefined : sessions.list.getSnapshot();
      if (list === undefined || list === null) return null;
      var ids = list.ids || [];
      var byId = list.byId || {};
      var chosen = null;
      for (var index = 0; index < ids.length; index += 1) {
        var record = byId[ids[index]];
        if (record === undefined || record === null) continue;
        var stamp = typeof record.updatedAt === "number" ? record.updatedAt : 0;
        if (chosen === null || stamp > chosen.stamp) chosen = { id: ids[index], stamp: stamp };
      }
      if (chosen === null) return null;
      var binding = sessions.binding(chosen.id);
      if (binding === undefined || binding === null) return null;
      var snapshot = binding.session === undefined ? null : binding.session.getSnapshot();
      var running = snapshot !== null && snapshot.running === true;
      var source = binding.eventSource;
      var entries = [];
      if (source !== undefined && source !== null) {
        var win = source.getSnapshot();
        if (win !== undefined && win !== null && win.entries !== undefined) entries = win.entries;
      }

      /* Fold the window into one cell per step: how many characters of output arrived, when
         the first one landed, and how many output tokens the provider reported at settle. */
      var order = [];
      var cells = Object.create(null);
      var messageTime = null;
      for (var e = 0; e < entries.length; e += 1) {
        var entry = entries[e];
        if (entry === undefined || entry === null) continue;
        if (entry.type === "event") {
          var meta = entry.event;
          if (meta !== undefined && meta !== null && meta.type === "assistant/message") {
            if (typeof meta.time === "number") messageTime = meta.time;
          }
          continue;
        }
        if (entry.type !== "transient") continue;
        var event = entry.event;
        if (event === undefined || event === null || event.type !== "assistant/live-chunk") continue;
        var data = event.data;
        if (data === undefined || data === null) continue;
        var key = String(data.attemptId) + ":" + String(data.turn) + ":" + String(data.step);
        var cell = cells[key];
        if (cell === undefined) {
          cell = { est: 0, output: null, first: null };
          cells[key] = cell;
          order.push(cell);
        }
        var chunk = data.chunk;
        if (chunk !== null && typeof chunk === "object" && chunk.type === "usage") {
          var usage = chunk.usage;
          if (usage !== null && typeof usage === "object" && typeof usage.output === "number") {
            cell.output = usage.output;
          }
          continue;
        }
        if (!isTokenDelta(chunk)) continue;
        cell.est += deltaTokens(chunk);
        if (cell.first === null && typeof event.time === "number") cell.first = event.time;
      }

      var total = 0;
      for (var c = 0; c < order.length; c += 1) total += order[c].est;

      /* The estimate is close but not exact, so every settled step that reports its real
         output tokens teaches a correction factor. It is clamped before it is used: one
         odd step must not swing the live reading for the rest of the session. */
      var calibration = null;
      var settled = null;
      for (var s = order.length - 1; s >= 0; s -= 1) {
        if (running && s === order.length - 1) continue;
        var cand = order[s];
        if (calibration === null && cand.output !== null && cand.est > 1) {
          var sample = cand.output / cand.est;
          if (sample > 0.3 && sample < 3) calibration = sample;
        }
        if (
          settled === null &&
          cand.output !== null &&
          cand.first !== null &&
          messageTime !== null &&
          messageTime - cand.first >= 200
        ) {
          settled = { tps: cand.output / ((messageTime - cand.first) / 1000), tokens: cand.output };
        }
        if (calibration !== null && settled !== null) break;
      }

      var newest = order.length > 0 ? order[order.length - 1] : null;
      return {
        sessionId: chosen.id,
        running: running,
        total: total,
        currentEst: newest === null ? 0 : newest.est,
        currentFirst: newest === null ? null : newest.first,
        currentOutput: newest === null ? null : newest.output,
        calibration: calibration,
        settled: settled,
      };
    }

    function makePill(ctx) {
      return function TokenSpeedPill() {
        var posState = React.useState(loadPos);
        var pos = posState[0];
        var setPos = posState[1];

        var rateState = React.useState(0);
        var rate = rateState[0];
        var setRate = rateState[1];

        var runningState = React.useState(false);
        var running = runningState[0];
        var setRunning = runningState[1];

        var tokensState = React.useState(0);
        var tokens = tokensState[0];
        var setTokens = tokensState[1];

        var settledState = React.useState(null);
        var settled = settledState[0];
        var setSettled = settledState[1];

        /* live = 近 1 秒速率（跟手）；step = 本步至今均速（可与官方数对照）。 */
        var modeState = React.useState("live");
        var mode = modeState[0];
        var setMode = modeState[1];

        var avgState = React.useState(0);
        var avg = avgState[0];
        var setAvg = avgState[1];

        /* Our own step average at the moment the provider settles, kept so the tooltip can
           show how far the estimate really was from the exact figure. */
        var estAvgRef = React.useRef(0);

        /* Which session the tick loop is reading, so the peer poll asks about the same one. */
        var sessionIdRef = React.useRef(null);

        /* Latest snapshot published by dsh-live-token-stats: { tokensPerSecond, outputTokens,
           generating, stallMs, exact, avgTokensPerSecond }. Null = peer absent, use our estimate. */
        var peerState = React.useState(null);
        var peer = peerState[0];
        var setPeer = peerState[1];

        var historyState = React.useState([]);
        var history = historyState[0];
        var setHistory = historyState[1];

        var seatState = React.useState(null);
        var seat = seatState[0];
        var setSeat = seatState[1];

        var rootRef = React.useRef(null);
        var dragRef = React.useRef(null);


        React.useEffect(function () {
          injectCss();
        }, []);

        /* Stream sampling: a sliding one-second window over the chunk counter, scaled by the
           provider's own tokens-per-chunk ratio. A window (not an EMA of 200ms deltas)
           is what stops the reading from jumping around: it answers "how fast right now"
           over a second of real output, which is the number people actually compare. */
        React.useEffect(function () {
          var disposed = false;
          var samples = [];
          var ratio = DEFAULT_CALIBRATION;
          /* Last cumulative estimate seen, so each tick contributes only its increment:
             summing cumulative counters would make the window mean nothing. */
          var lastTotal = 0;
          var currentId = null;
          /* Last tick that actually carried output (quiet ticks push zero samples too). */
          var lastActiveT = 0;

          var tick = function () {
            if (disposed) return;
            var info;
            try {
              info = readStream(ctx);
            } catch (error) {
              return;
            }
            if (info === null) {
              setRunning(false);
              return;
            }
            sessionIdRef.current = info.sessionId;
            if (info.calibration !== null) ratio = ratio * 0.7 + info.calibration * 0.3;

            if (!info.running) {
              samples = [];
              setRunning(false);
              setRate(0);
              setHistory([]);
              setTokens(0);
              if (info.settled !== null) setSettled(info.settled);
              return;
            }

            var now = Date.now();
            setRunning(true);
            var estTokens = info.currentEst * ratio;
            setTokens(Math.round(estTokens));
            /* 本步均速：本步估算 token ÷ 本步已流逝时间。与官方结算数同一口径
               （从首字开始算），所以停下来之后两者应当接近。 */
            var spent = info.currentFirst === null ? 0 : now - info.currentFirst;
            var stepAvg = estTokens > 0 && spent >= 200 ? estTokens / (spent / 1000) : 0;
            setAvg(stepAvg);
            if (stepAvg > 0) estAvgRef.current = stepAvg;

            if (currentId !== info.sessionId) {
              /* Another session took over: its counters start from its own zero. */
              currentId = info.sessionId;
              lastTotal = info.total;
              samples = [];
            }
            var delta = info.total - lastTotal;
            lastTotal = info.total;
            /* The event window is trimmed as it ages and is emptied when a transcript is
               cleared, so the cumulative estimate can step backwards. That is not output:
               drop the samples rather than letting stale ones carry a rate. */
            if (delta < 0) {
              delta = 0;
              samples = [];
            }
            if (delta > 0) lastActiveT = now;

            var prior = samples.length > 0 ? samples[samples.length - 1] : null;
            /* One sample per millisecond: a burst that lands inside a single tick must not
               stack up as several near-zero-width samples. */
            if (prior !== null && prior.t === now) prior.n += delta;
            else samples.push({ t: now, n: delta });
            while (samples.length > 1 && now - samples[0].t > WINDOW_MS * 2) samples.shift();

            if (lastActiveT === 0 || now - lastActiveT > IDLE_MS) {
              /* Nothing has arrived for the better part of a second: the honest reading is
                 zero, not the last value before the model paused. */
              setRate(0);
              setHistory([]);
              return;
            }

            /* While the stream is quiet the window's right edge stops at the last arrival:
               stretching it to "now" would average real output against silence and make the
               reading sag at the tail of every step. */
            var anchor = lastActiveT;
            var from = anchor - WINDOW_MS;
            var sum = 0;
            var oldest = null;
            var newestT = 0;
            for (var i = 0; i < samples.length; i += 1) {
              var sample = samples[i];
              /* Nothing past the anchor counts: while the stream is quiet the samples after
                 it exist only to prove time passed, and including them would stretch the
                 denominator over silence again. */
              if (sample.t < from || sample.t > anchor) continue;
              sum += sample.n;
              if (oldest === null) oldest = sample.t;
              newestT = sample.t;
            }
            if (sum <= 0 || oldest === null) {
              setRate(0);
              return;
            }
            /* A sample closes the tick it arrives in, so the covered time is
               newest-oldest plus that one tick, not newest-oldest. */
            var span = Math.max(Math.max(newestT, anchor) - oldest + SAMPLE_MS, MIN_SPAN_MS);
            var value = (sum / span) * 1000 * ratio;
            if (!Number.isFinite(value) || value < 0) value = 0;
            setRate(value);
            setHistory(function (list) {
              return list.concat([value]).slice(-27);
            });
          };

          tick();
          var timer = window.setInterval(tick, SAMPLE_MS);
          return function () {
            disposed = true;
            window.clearInterval(timer);
          };
        }, []);

        /* Seat: parked in the empty gutter on the right edge, one third down.
           Double-click returns here; drag anywhere and the spot is remembered. */
        React.useEffect(function () {
          if (pos !== null) return undefined;
          var disposed = false;
          var follow = function () {
            if (disposed) return;
            var element = rootRef.current;
            if (element === null) return;
            var box = element.getBoundingClientRect();
            var width = box.width > 0 ? box.width : 132;
            setSeat({
              left: Math.max(8, Math.round(window.innerWidth - width - 24)),
              top: Math.max(8, Math.round(window.innerHeight * SEAT_TOP_RATIO)),
              auto: true,
            });
          };
          follow();
          var timer = window.setInterval(follow, 800);
          window.addEventListener("resize", follow);
          return function () {
            disposed = true;
            window.clearInterval(timer);
            window.removeEventListener("resize", follow);
          };
        }, [pos]);

        /* Drag with native window listeners: React's delegated pointermove stops
           firing as soon as the cursor leaves the 26px pill, which made the pill
           feel nailed in place. Window listeners + pointer capture keep it glued
           to the cursor for the whole gesture. */
        React.useEffect(function () {
          var element = rootRef.current;
          if (element === null) return undefined;
          var drag = null;
          var last = null;

          var onDown = function (event) {
            if (event.button !== undefined && event.button !== 0) return;
            var rect = element.getBoundingClientRect();
            drag = {
              id: event.pointerId,
              dx: event.clientX - rect.left,
              dy: event.clientY - rect.top,
              startX: event.clientX,
              startY: event.clientY,
              moved: false,
            };
            dragRef.current = drag;
            try {
              element.setPointerCapture(event.pointerId);
            } catch (error) {
              /* capture is a nicety; window listeners still deliver the moves */
            }
          };

          var onMove = function (event) {
            if (drag === null || drag.id !== event.pointerId) return;
            if (!drag.moved) {
              if (Math.abs(event.clientX - drag.startX) < 4 && Math.abs(event.clientY - drag.startY) < 4) return;
              drag.moved = true;
              element.style.cursor = "grabbing";
              element.setAttribute("data-dragging", "1");
            }
            var width = element.getBoundingClientRect().width;
            last = {
              left: Math.max(0, Math.min(window.innerWidth - width - 2, Math.round(event.clientX - drag.dx))),
              top: Math.max(0, Math.min(window.innerHeight - 28, Math.round(event.clientY - drag.dy))),
            };
            setPos(last);
            event.preventDefault();
          };

          var onUp = function (event) {
            if (drag === null || drag.id !== event.pointerId) return;
            var finished = drag;
            drag = null;
            dragRef.current = null;
            element.style.cursor = "";
            element.removeAttribute("data-dragging");
            if (!finished.moved || last === null) return;
            savePos(last);
          };

          element.addEventListener("pointerdown", onDown);
          window.addEventListener("pointermove", onMove, true);
          window.addEventListener("pointerup", onUp, true);
          window.addEventListener("pointercancel", onUp, true);
          return function () {
            element.removeEventListener("pointerdown", onDown);
            window.removeEventListener("pointermove", onMove, true);
            window.removeEventListener("pointerup", onUp, true);
            window.removeEventListener("pointercancel", onUp, true);
          };
        }, []);

        /* Ask the peer for its reading: 8/s while it is generating, 1/s otherwise. Falls back
           to silence (and therefore to our own estimate) on any failure, including a 401 when
           the peer plugin is not installed at all. */
        React.useEffect(function () {
          if (typeof fetch !== "function") return undefined;
          var disposed = false;
          var timer = null;
          var counter = 0;
          var schedule = function (delay) {
            if (!disposed) timer = setTimeout(poll, delay);
          };
          var poll = function () {
            var sessionId = sessionIdRef.current;
            if (sessionId === null) {
              setPeer(null);
              schedule(1500);
              return;
            }
            var rpcId = "tsx-" + String(++counter);
            fetch("/dsh-live-token-stats/snapshot", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                type: "client-request",
                rpcId: rpcId,
                method: "snapshot",
                payload: { sessionId: String(sessionId) },
              }),
            })
              .then(function (response) {
                return response !== null && response.ok === true ? response.json() : null;
              })
              .then(function (full) {
                if (disposed) return;
                var value = null;
                if (full !== null && full.type === "server-response" && full.rpcId === rpcId && full.result !== undefined && full.result !== null && full.result.ok === true) {
                  value = full.result.value === undefined ? null : full.result.value;
                }
                setPeer(value);
                schedule(value !== null && value.generating === true ? 120 : 1000);
              })
              .catch(function () {
                if (disposed) return;
                setPeer(null);
                schedule(3000);
              });
          };
          poll();
          return function () {
            disposed = true;
            if (timer !== null) clearTimeout(timer);
          };
        }, []);

        var onDoubleClick = function () {
          savePos(null);
          setPos(null);
        };

        var placed = pos !== null ? pos : seat;
        var style = placed === null ? { visibility: "hidden" } : { left: placed.left + "px", top: placed.top + "px" };
        /* A counted number beats an estimated one, so the peer wins whenever it is reporting. A
           stall longer than 1.2s means the host stopped publishing a rate: show our own zero
           rather than a frozen figure. */
        var peerRate = peer !== null && typeof peer.tokensPerSecond === "number" && peer.tokensPerSecond > 0 ? peer.tokensPerSecond : null;
        var peerStalled = peer !== null && typeof peer.stallMs === "number" && peer.stallMs > 1200;
        var peerLive = running && peerRate !== null && !peerStalled;
        var current = mode === "step" ? avg : peerLive ? peerRate : rate;
        var live = running && current > 0;
        var resting = settled !== null && settled.tps > 0 ? settled.tps : null;
        var shown = live
          ? (peerLive ? "" : "~") + formatRate(current) + " tok/s"
          : resting !== null
            ? formatRate(resting) + " tok/s"
            : "\u2014 tok/s";
        var shownTokens = peer !== null && typeof peer.outputTokens === "number" && peer.outputTokens > 0 ? Math.round(peer.outputTokens) : tokens;
        /* How far the estimate landed from the provider's exact figure last time it settled:
           the only number here that can be checked against anything. */
        var deviation = "";
        if (settled !== null && estAvgRef.current > 0 && settled.tps > 0) {
          var delta = ((estAvgRef.current - settled.tps) / settled.tps) * 100;
          deviation = "\n\u4f30\u7b97 vs \u5b98\u65b9\uff1a" + (delta >= 0 ? "+" : "") + delta.toFixed(0) + "%";
        }
        var source = peer !== null
          ? "\n\u6570\u636e\u6e90\uff1adsh-live-token-stats \u7528 DeepSeek \u8bcd\u8868\u5206\u8bcd\u6570\u51fa\u6765\u7684\uff08\u771f\u6570\uff09"
          : "\n\u6570\u636e\u6e90\uff1a\u672c\u5730\u4f30\u7b97\uff08\u6570\u5b57\u524d\u5e26 ~ \u7684\u90fd\u662f\u4f30\u7684\uff09";
        var hint =
          "\u5b9e\u65f6 token \u8f93\u51fa\u901f\u5ea6\uff08\u62d6\u52a8\u79fb\u52a8\uff0c\u5355\u51fb\u5207\u6362\u5b9e\u65f6/\u672c\u6b65\u5747\u901f\uff0c\u53cc\u51fb\u56de\u9ed8\u8ba4\u4f4d\uff09" +
          (mode === "step" ? "\n\u5f53\u524d\uff1a\u672c\u6b65\u81f3\u4eca\u5747\u901f\uff08\u4f30\u7b97\uff09" : "\n\u5f53\u524d\uff1a\u8fd1 1 \u79d2\u5b9e\u65f6\u901f\u7387") +
          (settled !== null ? "\n\u4e0a\u4e00\u6b65\u7ed3\u7b97\uff08\u5b98\u65b9\uff09\uff1a" + formatRate(settled.tps) + " tok/s / " + settled.tokens + " tok" : "") +
          deviation +
          source;

        return h(
          "div",
          {
            ref: rootRef,
            className: "tsx-pill",
            "data-token-speed-pill": true,
            "data-token-speed-running": running ? "1" : undefined,
            "data-idle": running ? undefined : "1",
            "data-placed": placed === null ? undefined : "1",
            style: style,
            title: hint,
            "data-token-speed-mode": mode,
            "data-token-speed-source": peer !== null ? "peer" : "local",
            onClick: function () {
              setMode(function (value) {
                return value === "step" ? "live" : "step";
              });
            },
            onDoubleClick: onDoubleClick,
          },
          h("span", { className: "tsx-dot", "aria-hidden": "true" }),
          h("span", { className: "tsx-tps", "data-zero": shown === "\u2014 tok/s" ? "1" : undefined }, shown),
          running ? h(Sparkline, { points: history }) : null,
          live && shownTokens > 0 ? h("span", { className: "tsx-meta" }, shownTokens + " tok") : null,
        );
      };
    }

    var SLOTS = ["shell.overlay"];

    function apply(ctx) {
      injectCss();
      for (var index = 0; index < SLOTS.length; index += 1) {
        var slot = SLOTS[index];
        var Component = makePill(ctx);
        ctx.slots.inject(slot, function () {
          return ctx.slots.register({ name: slot, id: PLUGIN_ID + "-" + slot, order: 26 }, Component);
        });
      }
    }

    module.exports = { name: PLUGIN_ID, inject: ["slots", "sessions"], apply: apply };
    return module.exports;
  },
});

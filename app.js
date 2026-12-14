/* AI 비서실 대시보드
 * - 구글 로그인 게이트(GIS) · 세션 토큰은 sessionStorage에만
 * - ① 비서실 지시: 1회 질문, 25초 폴링, 화면에 뜨면 즉시 ack
 * - ② 에이전트 채팅방: 28초 피드 동기화, 3인 말풍선, 자동 회의
 */
(function () {
  "use strict";

  var CFG = window.APP_CONFIG || {};
  var RELAY = String(CFG.RELAY_URL || "").replace(/\/+$/, "");
  var OFFICE_POLL_MS = 25000;
  var ROOM_POLL_MS = 28000;
  var MEETING_TURNS = [4, 6, 8];

  var KEYS = {
    session: "ai_office.session",
    email: "ai_office.email",
    name: "ai_office.name",
    mode: "ai_office.mode",
    turns: "ai_office.turns",
    tab: "ai_office.tab"
  };

  var SPEAKERS = {
    me: { name: "나", initial: "나" },
    pickle: { name: "피클 AI", initial: "피" },
    muse: { name: "메타 뮤즈", initial: "뮤" }
  };

  var state = {
    session: sessionStorage.getItem(KEYS.session) || "",
    email: sessionStorage.getItem(KEYS.email) || "",
    name: sessionStorage.getItem(KEYS.name) || "",
    tab: sessionStorage.getItem(KEYS.tab) === "office" ? "office" : "room",
    mode: sessionStorage.getItem(KEYS.mode) === "meeting" ? "meeting" : "question",
    turns: MEETING_TURNS.indexOf(Number(sessionStorage.getItem(KEYS.turns))) >= 0
      ? Number(sessionStorage.getItem(KEYS.turns))
      : 4,
    roomItems: [],
    officeItems: [],
    roomRendered: false,
    hiddenBefore: "",
    acking: {},
    acked: {},
    sending: false,
    timers: {},
    gisReady: false,
    gsiLoading: false
  };

  function $(selector) {
    return document.querySelector(selector);
  }

  // ------------------------------------------------------------ utils
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function stripMeetingHeader(message) {
    return String(message == null ? "" : message).replace(
      /^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제\s*[:：]\s*/,
      ""
    );
  }

  function meetingTurnLabel(item) {
    if (!item || !item.meeting_id) return "";
    return Number(item.turn_index || 0) + "/" + Number(item.max_turns || 0);
  }

  function targetKey(source) {
    return source === "pickle" ? "pickle" : "muse";
  }

  function targetName(source) {
    return SPEAKERS[targetKey(source)].name;
  }

  function fmtTime(value) {
    if (!value) return "";
    var date = new Date(value);
    if (isNaN(date.getTime())) return "";
    var hh = String(date.getHours()).padStart(2, "0");
    var mm = String(date.getMinutes()).padStart(2, "0");
    return hh + ":" + mm;
  }

  function nowLabel() {
    return fmtTime(new Date().toISOString());
  }

  function isConfigured() {
    if (!RELAY || RELAY.indexOf("YOUR-RELAY") >= 0) return false;
    return true;
  }

  // ------------------------------------------------------------ API
  function ApiError(status, detail) {
    this.status = status;
    this.detail = detail;
    this.message =
      (detail && (detail.message || (detail.code ? detail.code : ""))) ||
      "요청을 처리하지 못했어요. (" + status + ")";
  }

  function api(path, options) {
    var opts = options || {};
    var headers = {};
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (state.session) headers["Authorization"] = "Bearer " + state.session;

    return fetch(RELAY + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    }).then(function (response) {
      if (response.status === 401) {
        logout("로그인이 만료됐어요. 다시 로그인해 주세요.");
        throw new ApiError(401, { message: "다시 로그인해 주세요." });
      }
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          if (!response.ok) {
            var detail = data && data.detail;
            if (Array.isArray(detail)) detail = { message: "입력 값을 확인해 주세요." };
            throw new ApiError(response.status, detail || {});
          }
          return data;
        });
    });
  }

  // ------------------------------------------------------------ 인증
  function saveSession(data) {
    state.session = data.session_token;
    state.email = data.email || "";
    state.name = data.name || data.email || "";
    sessionStorage.setItem(KEYS.session, state.session);
    sessionStorage.setItem(KEYS.email, state.email);
    sessionStorage.setItem(KEYS.name, state.name);
  }

  function clearSession() {
    state.session = "";
    state.email = "";
    state.name = "";
    state.roomItems = [];
    state.officeItems = [];
    state.roomRendered = false;
    state.hiddenBefore = "";
    Object.keys(KEYS).forEach(function (key) {
      if (key === "mode" || key === "turns" || key === "tab") return;
      sessionStorage.removeItem(KEYS[key]);
    });
  }

  function logout(message) {
    clearSession();
    stopPolling();
    if (window.google && google.accounts && google.accounts.id) {
      try {
        google.accounts.id.disableAutoSelect();
      } catch (err) {
        /* ignore */
      }
    }
    showLogin();
    $("#login-error").textContent = message || "";
  }

  function showLogin() {
    $("#app-view").classList.add("hidden");
    $("#login-view").classList.remove("hidden");
    // 세션이 만료돼 돌아온 경우에도 로그인 버튼이 있어야 한다
    if (isConfigured() && !state.gisReady && !state.gsiLoading) initGis();
  }

  function showApp() {
    $("#login-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    $("#me-name").textContent = state.name || state.email || "";
    applyTab(state.tab, true);
    refreshActiveTab(); // 첫 화면을 기다리지 않고 바로 채운다
  }

  function refreshActiveTab() {
    if (!state.session) return;
    if (state.tab === "office") refreshOffice();
    else refreshRoom();
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[data-gsi="1"]');
      if (existing) return resolve();
      var script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.defer = true;
      script.setAttribute("data-gsi", "1");
      script.onload = function () {
        resolve();
      };
      script.onerror = function () {
        reject(new Error("gis_load_failed"));
      };
      document.head.appendChild(script);
    });
  }

  function onCredential(response) {
    if (!response || !response.credential) {
      $("#login-error").textContent = "구글 로그인 응답을 받지 못했어요. 다시 시도해 주세요.";
      return;
    }
    $("#login-error").textContent = "";
    api("/api/auth/google", { method: "POST", body: { id_token: response.credential } })
      .then(function (data) {
        saveSession(data);
        showApp();
        restartPolling();
      })
      .catch(function (err) {
        $("#login-error").textContent =
          err.status === 403
            ? "허용 목록(ALLOWED_EMAILS)에 없는 계정이에요. 등록된 구글 계정으로 로그인해 주세요."
            : err.message || "로그인에 실패했어요.";
      });
  }

  function initGis() {
    if (state.gisReady || state.gsiLoading) return;
    var clientId = String(CFG.GOOGLE_CLIENT_ID || "");
    if (!clientId || clientId.indexOf("YOUR_GOOGLE") >= 0) {
      if (!$("#login-note").textContent) {
        $("#login-note").textContent =
          "config.js의 GOOGLE_CLIENT_ID를 채우면 구글 로그인 버튼이 나타납니다.";
      }
      return;
    }
    state.gsiLoading = true;
    loadScript("https://accounts.google.com/gsi/client")
      .then(function () {
        if (!window.google || !google.accounts || !google.accounts.id) {
          throw new Error("gis_missing");
        }
        google.accounts.id.initialize({
          client_id: clientId,
          callback: onCredential,
          ux_mode: "popup",
          auto_select: false,
          cancel_on_tap_outside: true,
          locale: "ko"
        });
        google.accounts.id.renderButton($("#gsi-button"), {
          theme: "outline",
          size: "large",
          shape: "pill",
          text: "signin_with",
          logo_alignment: "center",
          locale: "ko"
        });
        state.gisReady = true;
        state.gsiLoading = false;
      })
      .catch(function () {
        state.gsiLoading = false;
        $("#login-note").textContent =
          "구글 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인하고 새로고침해 주세요.";
      });
  }

  // ------------------------------------------------------------ 탭
  function applyTab(tab, silent) {
    state.tab = tab === "office" ? "office" : "room";
    sessionStorage.setItem(KEYS.tab, state.tab);
    document.querySelectorAll(".tab").forEach(function (button) {
      var on = button.getAttribute("data-tab") === state.tab;
      button.classList.toggle("on", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
    });
    $("#tab-office").classList.toggle("hidden", state.tab !== "office");
    $("#tab-room").classList.toggle("hidden", state.tab !== "room");
    if (!silent) {
      if (state.tab === "office") refreshOffice();
      else refreshRoom();
      restartPolling();
    }
  }

  // ------------------------------------------------------------ ① 비서실 지시
  function renderOffice() {
    var list = $("#office-list");
    var items = state.officeItems;
    if (!items.length) {
      list.innerHTML =
        '<p class="empty">아직 지시가 없어요.<br />대상을 고르고 한 번만 물어보세요.</p>';
      return;
    }
    var html = items
      .map(function (item) {
        var key = targetKey(item.source);
        var done = item.status === "done";
        var reply = item.reply
          ? '<p class="a">' + esc(item.reply) + "</p>"
          : done
          ? ""
          : '<p class="a">아직 답변이 없어요. 25초마다 확인하고 있어요.</p>';
        var stamp = done ? fmtTime(item.replied_at) : fmtTime(item.created_at);
        return (
          '<article class="card" data-id="' +
          esc(item.id) +
          '">' +
          '<div class="card-head">' +
          '<span class="target ' +
          key +
          '">' +
          esc(SPEAKERS[key].name) +
          "</span>" +
          '<span class="state ' +
          (done ? "done" : "") +
          '">' +
          (done ? "답변 완료" : "대기 중") +
          "</span>" +
          "</div>" +
          '<p class="q">' +
          esc(item.message) +
          "</p>" +
          reply +
          '<p class="time">' +
          esc(stamp) +
          " · " +
          (done ? "답변 받음" : "전달됨") +
          "</p>" +
          "</article>"
        );
      })
      .join("");
    list.innerHTML = html;
  }

  function refreshOffice() {
    return api("/api/agent-chat/feed?limit=200")
      .then(function (data) {
        var items = (data && data.items) || [];
        state.officeItems = items
          .filter(function (item) {
            return !item.meeting_id;
          })
          .sort(function (a, b) {
            return String(b.created_at || "").localeCompare(String(a.created_at || ""));
          });
        renderOffice();
        ackItems(state.officeItems);
      })
      .catch(function (err) {
        if (err.status !== 401) {
          $("#office-list").innerHTML =
            '<p class="empty">' + esc(err.message || "지시를 불러오지 못했어요.") + "</p>";
        }
      });
  }

  function sendOffice(event) {
    if (event) event.preventDefault();
    var input = $("#office-input");
    var message = input.value.trim();
    if (!message) {
      input.focus();
      return;
    }
    var target = $("#office-target").value === "pickle" ? "pickle" : "web";
    var button = $("#office-send");
    button.disabled = true;
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: message, source: target, meeting_turns: 1 }
    })
      .then(function () {
        input.value = "";
        return refreshOffice();
      })
      .catch(function (err) {
        $("#office-list").innerHTML =
          '<p class="empty">' + esc(err.message || "보내지 못했어요.") + "</p>";
      })
      .then(function () {
        button.disabled = false;
      });
  }

  // ------------------------------------------------------------ ② 채팅방
  function meetingBubble(item, speakerKey) {
    var who = SPEAKERS[speakerKey];
    var turn = meetingTurnLabel(item);
    return (
      '<div class="msg ' +
      speakerKey +
      '">' +
      '<div class="avatar" aria-hidden="true">' +
      who.initial +
      "</div>" +
      '<div class="col">' +
      '<div class="meta"><span class="who">' +
      esc(who.name) +
      "</span>" +
      (turn ? '<span class="turn">' + esc(turn) + "</span>" : "") +
      '<span class="time">' +
      esc(fmtTime(item.created_at)) +
      "</span></div>" +
      '<div class="bubble">' +
      esc(stripMeetingHeader(item.message)) +
      "</div>" +
      "</div>" +
      "</div>"
    );
  }

  function replyBubble(item) {
    var speakerKey = targetKey(item.source);
    var who = SPEAKERS[speakerKey];
    var turn = meetingTurnLabel(item);
    return (
      '<div class="msg ' +
      speakerKey +
      '">' +
      '<div class="avatar" aria-hidden="true">' +
      who.initial +
      "</div>" +
      '<div class="col">' +
      '<div class="meta"><span class="who">' +
      esc(who.name) +
      "</span>" +
      (turn ? '<span class="turn">' + esc(turn) + "</span>" : "") +
      '<span class="time">' +
      esc(fmtTime(item.replied_at)) +
      "</span></div>" +
      '<div class="bubble">' +
      esc(item.reply) +
      "</div>" +
      "</div>" +
      "</div>"
    );
  }

  function typingBubble(item) {
    var speakerKey = targetKey(item.source);
    var who = SPEAKERS[speakerKey];
    var turn = meetingTurnLabel(item);
    return (
      '<div class="msg ' +
      speakerKey +
      '">' +
      '<div class="avatar" aria-hidden="true">' +
      who.initial +
      "</div>" +
      '<div class="col">' +
      '<div class="meta"><span class="who">' +
      esc(who.name) +
      "</span>" +
      (turn ? '<span class="turn">' + esc(turn) + "</span>" : "") +
      '<span class="time">답변 준비 중</span></div>' +
      '<div class="bubble typing" aria-label="답변 준비 중"><i></i><i></i><i></i></div>' +
      "</div>" +
      "</div>"
    );
  }

  function relayBadge(item) {
    var done = item.status === "done";
    var label =
      "🤝 회의 " +
      meetingTurnLabel(item) +
      " · " +
      targetName(item.source) +
      "에게 " +
      (done ? "전달 완료" : "전달 중");
    return (
      '<div class="relay-row"><span class="relay-badge' +
      (done ? " done" : "") +
      '"><span class="relay-text">' +
      esc(label) +
      "</span></span></div>"
    );
  }

  function visibleRoomItems() {
    if (!state.hiddenBefore) return state.roomItems;
    return state.roomItems.filter(function (item) {
      return String(item.created_at || "") > state.hiddenBefore;
    });
  }

  function renderRoom() {
    var list = $("#room-list");
    var items = visibleRoomItems();
    var total = state.roomItems.length;
    $("#room-count").textContent = total
      ? items.length === total
        ? "메시지 " + total + "개"
        : "메시지 " + items.length + "/" + total + "개 · 화면만 정리됨"
      : "";
    $("#room-undo").classList.toggle("hidden", !state.hiddenBefore);

    if (!items.length) {
      list.innerHTML = state.hiddenBefore
        ? '<p class="empty">화면을 정리했어요.<br />서버 기록은 그대로 있고, <b>되돌리기</b>로 다시 볼 수 있어요.</p>'
        : '<p class="empty">아직 대화가 없어요.<br />아래에서 1회 질문을 보내거나 🤝 자동 회의를 켜 보세요.</p>';
      state.roomRendered = true;
      return;
    }
    var nearBottom =
      !state.roomRendered || list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    var html = items
      .map(function (item) {
        var relayed = !!item.meeting_id && Number(item.turn_index || 0) >= 2;
        var parts = [];
        if (relayed) parts.push(relayBadge(item));
        else parts.push(meetingBubble(item, "me"));
        if (item.reply) parts.push(replyBubble(item));
        else if (item.status === "pending") parts.push(typingBubble(item));
        return parts.join("");
      })
      .join("");
    list.innerHTML = html;
    if (nearBottom) list.scrollTop = list.scrollHeight;
    state.roomRendered = true;

    // 화면에 띄운 완료 항목만 즉시 확인 처리
    ackItems(
      items.filter(function (item) {
        return item.status === "done";
      })
    );
  }

  function updateRoomStatus() {
    var status = $("#room-status");
    status.classList.remove("error");
    var pending = state.roomItems.filter(function (item) {
      return item.status === "pending";
    });
    if (pending.length) {
      status.textContent = "다음 답변을 기다려요 · " + targetName(pending[0].source);
      status.classList.add("waiting");
      return;
    }
    status.classList.remove("waiting");
    if (!state.roomItems.length) {
      status.textContent = "1회 질문은 한 번에 끝나고, 자동 회의는 4·6·8턴으로 이어져요.";
    } else if (state.hiddenBefore) {
      status.textContent = "화면만 정리된 상태예요 · 서버 기록은 그대로 있어요";
    } else {
      status.textContent = "모든 답변을 받았어요 · 마지막 동기화 " + nowLabel();
    }
  }

  function refreshRoom() {
    return api("/api/agent-chat/feed?limit=200")
      .then(function (data) {
        state.roomItems = (data && data.items) || [];
        renderRoom();
        updateRoomStatus();
      })
      .catch(function (err) {
        if (err.status !== 401) {
          var status = $("#room-status");
          status.textContent = err.message || "피드를 불러오지 못했어요.";
          status.classList.add("error");
        }
      });
  }

  function ackItems(items) {
    (items || []).forEach(function (item) {
      if (!item || !item.id || item.acked || state.acked[item.id] || state.acking[item.id]) return;
      state.acking[item.id] = true;
      api("/api/muse-chat/ack", { method: "POST", body: { id: item.id } })
        .then(function () {
          item.acked = true;
          state.acked[item.id] = true;
        })
        .catch(function () {
          /* 다음 폴링에 다시 시도 */
        })
        .then(function () {
          delete state.acking[item.id];
        });
    });
  }

  function applyMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "question";
    sessionStorage.setItem(KEYS.mode, state.mode);
    document.querySelectorAll(".mode-btn").forEach(function (button) {
      button.classList.toggle("on", button.getAttribute("data-mode") === state.mode);
    });
    $("#turns-pills").classList.toggle("hidden", state.mode !== "meeting");
    applyTurns(state.turns);
  }

  function applyTurns(turns) {
    var value = Number(turns);
    if (MEETING_TURNS.indexOf(value) < 0) value = 4;
    state.turns = value;
    sessionStorage.setItem(KEYS.turns, String(value));
    document.querySelectorAll(".pill").forEach(function (button) {
      button.classList.toggle("on", Number(button.getAttribute("data-turns")) === value);
    });

    var input = $("#room-input");
    var hint = $("#room-hint");
    if (state.mode === "meeting") {
      hint.textContent =
        value + "턴 동안 메타 뮤즈와 피클 AI가 번갈아 답해요. 마지막 턴에서 마무리해요.";
      input.placeholder = value + "턴 회의 주제를 적어 주세요 · 예: 이번 주 뷰티 콘텐츠 주제 정하기";
    } else {
      hint.textContent = "메타 뮤즈가 한 번 답해요. 회의보다 짧게 끝나요.";
      input.placeholder = "피클 AI에게 한 번 물어볼 내용을 적어 주세요";
    }
  }

  function autoGrow(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 108) + "px";
  }

  function sendRoom() {
    var input = $("#room-input");
    var message = input.value.trim();
    if (!message || state.sending) {
      if (!message) input.focus();
      return;
    }
    var meeting = state.mode === "meeting";
    var button = $("#room-send");
    state.sending = true;
    button.disabled = true;
    api("/api/muse-chat/send", {
      method: "POST",
      body: {
        message: message,
        source: "web",
        meeting_turns: meeting ? state.turns : 1
      }
    })
      .then(function () {
        input.value = "";
        autoGrow(input);
        return refreshRoom();
      })
      .catch(function (err) {
        var status = $("#room-status");
        status.textContent = err.message || "보내지 못했어요.";
        status.classList.add("error");
      })
      .then(function () {
        state.sending = false;
        button.disabled = false;
      });
  }

  // ------------------------------------------------------------ 폴링
  function stopPolling() {
    if (state.timers.loop) clearTimeout(state.timers.loop);
    state.timers.loop = null;
    if (state.timers.live) clearInterval(state.timers.live);
    state.timers.live = null;
  }

  function restartPolling() {
    stopPolling();
    if (!state.session) return;
    var kind = state.tab;
    var delay = kind === "office" ? OFFICE_POLL_MS : ROOM_POLL_MS;
    state.timers.live = setInterval(function () {
      if (!state.session || state.tab !== kind) return;
      if (kind === "office") refreshOffice();
      else refreshRoom();
    }, delay);
  }

  // ------------------------------------------------------------ 초기화
  function bindUi() {
    document.querySelectorAll(".tab").forEach(function (button) {
      button.addEventListener("click", function () {
        applyTab(button.getAttribute("data-tab"));
      });
    });

    document.querySelectorAll(".mode-btn").forEach(function (button) {
      button.addEventListener("click", function () {
        applyMode(button.getAttribute("data-mode"));
      });
    });

    document.querySelectorAll(".pill").forEach(function (button) {
      button.addEventListener("click", function () {
        applyTurns(button.getAttribute("data-turns"));
      });
    });

    $("#office-form").addEventListener("submit", sendOffice);
    $("#room-send").addEventListener("click", sendRoom);

    $("#room-input").addEventListener("input", function (event) {
      autoGrow(event.target);
    });
    $("#room-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        sendRoom();
      }
    });
    $("#office-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        sendOffice();
      }
    });

    $("#room-clear").addEventListener("click", function () {
      if (!state.roomItems.length) return;
      state.hiddenBefore = new Date().toISOString();
      state.roomRendered = false;
      renderRoom();
      updateRoomStatus();
    });

    $("#room-undo").addEventListener("click", function () {
      state.hiddenBefore = "";
      state.roomRendered = false;
      renderRoom();
      updateRoomStatus();
    });

    $("#logout-btn").addEventListener("click", function () {
      logout("");
    });

    $("#refresh-btn").addEventListener("click", function () {
      if (state.tab === "office") refreshOffice();
      else refreshRoom();
    });

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "visible" || !state.session) return;
      if (state.tab === "office") refreshOffice();
      else refreshRoom();
    });
  }

  function init() {
    bindUi();
    applyMode(state.mode);
    applyTurns(state.turns);

    if (!isConfigured()) {
      clearSession();
      $("#login-note").textContent =
        "config.js의 RELAY_URL을 먼저 채워 주세요. (예: https://ai-office-relay.onrender.com)";
      initGis();
      return;
    }

    if (state.session) {
      showApp();
      restartPolling();
    } else {
      $("#login-view").classList.remove("hidden");
      initGis();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

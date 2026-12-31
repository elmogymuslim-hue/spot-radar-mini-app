/* ==========================================================================
   Binance Spot Universe Radar — Telegram Mini App (Arabic RTL)
   Pure Vanilla JS · Zero Build Step · Schema v1.3.0+
   ========================================================================== */

(() => {
  "use strict";

  const DATA_URL = "./data/spot_radar_latest.json";
  const FORWARD_TRACKER_URL = "./data/forward_tracker_summary.json";
  const FORWARD_TRADES_CSV_URL = "./data/forward_tracker_trades.csv";
  const NEAR_MISS_TRACKER_URL = "./data/near_miss_tracker.json";
  const LAB_1H_RADAR_URL = "./data/spot_radar_1h_latest.json";
  const LAB_1H_SUMMARY_URL = "./data/lab_1h_summary.json";
  const LAB_1H_TRADES_CSV_URL = "./data/lab_1h_trades.csv";
  const SPOT_ROUND_TRIP_FEE = 0.003; // 0.20% Spot fee + 0.10% slippage buffer (matches scanner)
  const MAX_PORTFOLIO_HEAT_PCT = 3.0; // Recommended max open risk across simultaneous trades
  const STORAGE_KEY = "spot_radar_miniapp_prefs_v1";

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const state = {
    payload: null,
    isPreview: false,
    activeTab: "candidates", // "candidates" | "radar" | "lab1h"
    activeRadarFilter: "all",
    radarSearch: "",
    activeCandidate: null,
    drawerTab: "calc", // "calc" | "details"
    drawerSource: "4H", // "4H" | "1H"
    drawerMeta: null,
    drawerTradeContext: null,
    calc: loadPrefs(),
    lastSparkId: 0,
    forwardTracker: { status: "idle", data: null, error: null },
    forwardTrades: { status: "idle", rows: [], error: null },
    nearMiss: { status: "idle", data: null, error: null },
    ftOpenDetails: new Set(),
    lab1h: {
      radar: { status: "idle", data: null, error: null },
      summary: { status: "idle", data: null, error: null },
      trades: { status: "idle", rows: [], error: null },
    },
  };

  function loadPrefs() {
    const defaults = {
      mode: "percent", // "percent" | "fixed"
      balance: 1000,
      riskPctNormal: 1.0,
      riskPctCounter: 0.5,
      fixedLossNormal: 10,
      fixedLossCounter: 5,
      entryBasis: "mid", // "mid" | "high" | "low" | "live"
      t1ExitNormal: 50,
      t1ExitCounter: 70,
      maxPositionPct: 25, // Max single-coin allocation cap (25%–30% recommended)
      clampToBalance: true,
    };
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return { ...defaults, ...saved };
    } catch {
      return defaults;
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.calc));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  // ---------------------------------------------------------------------------
  // Telegram WebApp Integration
  // ---------------------------------------------------------------------------

  const tg = window.Telegram?.WebApp || null;

  function initTelegram() {
    if (!tg) return;
    try {
      tg.ready();
      tg.expand();
      applyTelegramTheme();
      tg.onEvent("themeChanged", applyTelegramTheme);
      tg.BackButton.onClick(() => {
        if (state.activeCandidate) {
          closeDrawer();
        }
      });
    } catch {
      // Running outside Telegram client or older WebView
    }
  }

  function applyTelegramTheme() {
    if (!tg) return;
    const scheme = tg.colorScheme === "light" ? "light" : "dark";
    document.documentElement.dataset.colorScheme = scheme;

    const tp = tg.themeParams || {};
    const rootStyle = document.documentElement.style;
    const map = {
      "--tg-theme-bg-color": tp.bg_color,
      "--tg-theme-secondary-bg-color": tp.secondary_bg_color,
      "--tg-theme-section-bg-color": tp.section_bg_color,
      "--tg-theme-header-bg-color": tp.header_bg_color,
      "--tg-theme-text-color": tp.text_color,
      "--tg-theme-hint-color": tp.hint_color,
      "--tg-theme-link-color": tp.link_color,
      "--tg-theme-button-color": tp.button_color,
      "--tg-theme-button-text-color": tp.button_text_color,
      "--tg-theme-destructive-text-color": tp.destructive_text_color,
    };
    Object.entries(map).forEach(([k, v]) => {
      if (v) rootStyle.setProperty(k, v);
    });

    const bg = tp.bg_color || (scheme === "light" ? "#f4f6f9" : "#0e1621");
    const hdr = tp.header_bg_color || tp.secondary_bg_color || bg;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", hdr);
    try {
      tg.setBackgroundColor?.(bg);
      tg.setHeaderColor?.(hdr);
    } catch {
      // Ignore unsupported versions
    }
  }

  function haptic(type = "light") {
    try {
      if (type === "selection") {
        tg?.HapticFeedback?.selectionChanged?.();
      } else {
        tg?.HapticFeedback?.impactOccurred?.(type);
      }
    } catch {
      // Ignore
    }
  }

  function openExternalLink(url) {
    try {
      if (tg?.openLink) {
        tg.openLink(url);
        return;
      }
    } catch {
      // Fallback below
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  // ---------------------------------------------------------------------------
  // Formatting & Safety Helpers
  // ---------------------------------------------------------------------------

  const HTML_ESC = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };

  function esc(val) {
    return String(val ?? "").replace(/[&<>"']/g, (ch) => HTML_ESC[ch]);
  }

  function isFiniteNum(v) {
    return typeof v === "number" && Number.isFinite(v);
  }

  function toNum(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmtPrice(val) {
    if (val === null || val === undefined || val === "") return "—";
    const n = Number(val);
    if (!Number.isFinite(n)) return "—";
    const abs = Math.abs(n);
    if (abs >= 1000) return n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
    if (abs >= 100) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (abs >= 10) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
    if (abs >= 1) return n.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 4 });
    if (abs >= 0.01) return n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 5 });
    return n.toLocaleString("en-US", { minimumFractionDigits: 5, maximumFractionDigits: 6 });
  }

  function fmtRatio(val, decimals = 5) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "—";
    return n.toFixed(decimals);
  }

  function fmtPct(val, decimals = 2, showPlus = true) {
    if (val === null || val === undefined) return "—";
    const n = Number(val);
    if (!Number.isFinite(n)) return "—";
    const sign = showPlus && n > 0 ? "+" : "";
    return `${sign}${n.toFixed(decimals)}%`;
  }

  function fmtUsd(val, decimals = 2) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "—";
    const sign = n < 0 ? "-" : "";
    return `${sign}$${Math.abs(n).toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}`;
  }

  function fmtUsdCompact(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "—";
    const abs = Math.abs(n);
    if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
    return `$${n.toFixed(0)}`;
  }

  function fmtQty(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return "0";
    if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
    if (n >= 10) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
    if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 3 });
    return n.toLocaleString("en-US", { maximumFractionDigits: 5 });
  }

  function splitSymbol(sym) {
    const s = String(sym || "").toUpperCase();
    if (s.endsWith("USDT") && s.length > 4) {
      return { base: s.slice(0, -4), quote: "USDT" };
    }
    return { base: s, quote: "" };
  }

  function computeAgeAr(isoStr) {
    if (!isoStr) return "";
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return "";
    const mins = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 60000));
    if (mins < 1) return "الآن";
    if (mins < 60) return `${mins} د`;
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hrs < 24) return rem > 0 ? `${hrs} س ${rem} د` : `${hrs} س`;
    const days = Math.floor(hrs / 24);
    return `${days} ي`;
  }

  function formatEetHm(isoStr) {
    if (!isoStr) return "";
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) {
      const text = String(isoStr).trim();
      if (!text) return "";
      if (/\b(?:AM|PM)\b/i.test(text)) {
        return text
          .replace(/GMT\+3|UTC\+3|\+03(?::?00)?/i, "EEST")
          .replace(/GMT\+2|UTC\+2|\+02(?::?00)?/i, "EET");
      }
      const m = text.match(/^(\d{1,2}):(\d{2})(?:\s+([A-Za-z0-9+:-]+))?$/);
      if (m) {
        const h24 = Number(m[1]);
        const mm = Number(m[2]);
        if (h24 >= 0 && h24 <= 23 && mm >= 0 && mm <= 59) {
          const h12 = h24 % 12 || 12;
          const ampm = h24 >= 12 ? "PM" : "AM";
          const rawTz = String(m[3] || "EET").toUpperCase();
          const tz = /^(?:EEST|GMT\+3|UTC\+3|\+03(?::?00)?)$/.test(rawTz) ? "EEST" : "EET";
          return `${h12}:${String(mm).padStart(2, "0")} ${ampm} ${tz}`;
        }
      }
      return text;
    }
    try {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Cairo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(dt);
      const pick = (t) => Number(parts.find((p) => p.type === t)?.value ?? 0);
      const cairoUtcMs = Date.UTC(
        pick("year"),
        pick("month") - 1,
        pick("day"),
        pick("hour"),
        pick("minute"),
        pick("second")
      );
      const offsetMin = Math.round((cairoUtcMs - dt.getTime()) / 60000);
      const tz = offsetMin >= 150 ? "EEST" : "EET";
      const h24 = pick("hour");
      const h12 = h24 % 12 || 12;
      const ampm = h24 >= 12 ? "PM" : "AM";
      const mm = String(pick("minute")).padStart(2, "0");
      return `${h12}:${mm} ${ampm} ${tz}`;
    } catch {
      const eet = new Date(dt.getTime() + 2 * 3600 * 1000);
      const h24 = eet.getUTCHours();
      const h12 = h24 % 12 || 12;
      const ampm = h24 >= 12 ? "PM" : "AM";
      const mm = String(eet.getUTCMinutes()).padStart(2, "0");
      return `${h12}:${mm} ${ampm} EET`;
    }
  }

  function parseIsoMsSafe(isoStr) {
    if (isoStr === null || isoStr === undefined) return null;
    const text = String(isoStr).trim();
    if (!text) return null;
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? ms : null;
  }

  function formatEetDateTime(isoStr, { includeTz = false } = {}) {
    const ms = parseIsoMsSafe(isoStr);
    if (ms === null) return "";
    const dt = new Date(ms);
    try {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Cairo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(dt);
      const pick = (t) => Number(parts.find((p) => p.type === t)?.value ?? 0);
      const cairoUtcMs = Date.UTC(
        pick("year"),
        pick("month") - 1,
        pick("day"),
        pick("hour"),
        pick("minute"),
        pick("second")
      );
      const offsetMin = Math.round((cairoUtcMs - ms) / 60000);
      const tz = offsetMin >= 150 ? "EEST" : "EET";
      const dd = String(pick("day")).padStart(2, "0");
      const mo = String(pick("month")).padStart(2, "0");
      const h24 = pick("hour");
      const h12 = h24 % 12 || 12;
      const ampm = h24 >= 12 ? "PM" : "AM";
      const mm = String(pick("minute")).padStart(2, "0");
      return includeTz ? `${dd}/${mo} · ${h12}:${mm} ${ampm} ${tz}` : `${dd}/${mo} · ${h12}:${mm} ${ampm}`;
    } catch {
      const eet = new Date(ms + 2 * 3600 * 1000);
      const dd = String(eet.getUTCDate()).padStart(2, "0");
      const mo = String(eet.getUTCMonth() + 1).padStart(2, "0");
      const h24 = eet.getUTCHours();
      const h12 = h24 % 12 || 12;
      const ampm = h24 >= 12 ? "PM" : "AM";
      const mm = String(eet.getUTCMinutes()).padStart(2, "0");
      return includeTz ? `${dd}/${mo} · ${h12}:${mm} ${ampm} EET` : `${dd}/${mo} · ${h12}:${mm} ${ampm}`;
    }
  }

  function formatDurationAr(ms, { prefix = "" } = {}) {
    if (!Number.isFinite(ms)) return "";
    const clamped = Math.max(0, ms);
    const totalMins = Math.floor(clamped / 60000);
    if (totalMins < 60) {
      return `${prefix}${totalMins}د`;
    }
    const totalHours = Math.floor(totalMins / 60);
    if (totalHours < 24) {
      return `${prefix}${totalHours}س`;
    }
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    return remHours > 0 ? `${prefix}${days}ي ${remHours}س` : `${prefix}${days}ي`;
  }

  // ---------------------------------------------------------------------------
  // Domain Labels (matched to src/spot_universe_scanner.py v1.4.0)
  // ---------------------------------------------------------------------------

  const GATE_MAP = {
    OPEN: { label: "مفتوح", cls: "gate-open" },
    SELECTIVE: { label: "انتقائي", cls: "gate-selective" },
    DEFENSIVE: { label: "دفاعي (USDT)", cls: "gate-defensive" },
  };

  const CLOUD_POS_MAP = {
    ABOVE: { label: "فوق السحابة", short: "فوق ✓", cls: "pos-above" },
    INSIDE: { label: "داخل السحابة", short: "داخل", cls: "pos-inside" },
    BELOW: { label: "تحت السحابة", short: "تحت", cls: "pos-below" },
    UNKNOWN: { label: "غير متاح", short: "—", cls: "pos-unknown" },
  };

  const APPETITE_MAP = {
    STRONG: { label: "قوية", cls: "pos-above" },
    MIXED: { label: "متذبذبة", cls: "pos-inside" },
    WEAK: { label: "سيطرة BTC", cls: "pos-below" },
    UNKNOWN: { label: "—", cls: "pos-unknown" },
  };

  const SETUP_MAP = {
    SPRING: "كنس سيولة · Spring",
    ABSORPTION: "امتصاص · Absorption",
    NO_SUPPLY: "إعادة اختبار · No-Supply",
    FRESH_BREAKOUT: "اختراق طازج",
    TREND_HOLD: "استمرار صاعد",
    PRE_BREAKOUT: "قرب اختراق",
    NONE: "مراقبة",
  };

  const MOM_STATE_MAP = {
    bull_rising: "صاعد يتسارع",
    bull_falling: "صاعد يضعف",
    bear_rising: "هابط يضعف",
    bear_falling: "هابط يتسارع",
    unknown: "غير محدد",
  };

  const DELTA_MAP = {
    NEW: { label: "جديد", cls: "delta-new" },
    UP: { label: "↑ تحسن", cls: "delta-up-badge" },
    DOWN: { label: "↓ تراجع", cls: "delta-down-badge" },
    SAME: { label: "— ثابت", cls: "delta-same-badge" },
  };

  const SCORE_CHECK_LABELS = {
    structure: "هيكل الصفقة الأساسي",
    rs_positive: "تفوق على BTC",
    rvol_ok: "السيولة النسبية (RVOL)",
    mtf_ok: "اتجاه الإطار الأكبر",
    depth_ok: "عمق وسبريد الطلبات",
    rr_ok: "عائد/مخاطرة (R:R)",
    trigger_closed: "شمعة التأكيد المغلقة",
  };

  const RADAR_GROUP_DEFS = [
    { key: "accumulation_sweep", title: "تجميع / كنس سيولة", sub: "Spring · Absorption", icon: "🧲" },
    { key: "fresh_breakout", title: "اختراق طازج", sub: "Fresh Breakout · No-Supply", icon: "🚀" },
    { key: "pre_breakout_trend", title: "قرب اختراق / استمرار", sub: "Pre-Breakout · Trend Hold", icon: "📈" },
    { key: "squeeze_coiling", title: "ضغط Squeeze", sub: "انضغاط تذبذب", icon: "🗜" },
    { key: "top_rs_btc", title: "الأقوى مقابل BTC", sub: "RS 7D > +1%", icon: "⚡" },
  ];

  function isCounterHtf(c, htfLabel) {
    return c?.mtf?.cloud_pos === "BELOW" || c?.mtf?.trend === "BEARISH_STRONG";
  }

  function isChasing(c, minRr) {
    const plan = c?.plan || {};
    const liveRrBlend = plan.live_rr_blended_net ?? plan.live_rr_net;
    if (!plan.price_above_entry || liveRrBlend === null || liveRrBlend === undefined) return false;
    return Number(liveRrBlend) < Number(minRr || 1.75) || Number(liveRrBlend) < toNum(plan.rr_blended_net) - 0.30;
  }

  function getOrderedCandidates(payload) {
    const cands = Array.isArray(payload?.candidates) ? payload.candidates : [];
    const primarySym = payload?.decision?.primary_symbol;
    if (!primarySym) return cands.slice(0, 8);
    const primary = cands.find((c) => c.symbol === primarySym);
    if (!primary) return cands.slice(0, 8);
    const rest = cands.filter((c) => c.symbol !== primarySym);
    return [primary, ...rest].slice(0, 8);
  }

  // ---------------------------------------------------------------------------
  // SVG Sparkline Renderer
  // ---------------------------------------------------------------------------

  function buildSparklineSvg(values, opts = {}) {
    const arr = Array.isArray(values)
      ? values.map(Number).filter((n) => Number.isFinite(n))
      : [];
    const width = opts.width || 112;
    const height = opts.height || 36;
    const padX = 2.5;
    const padY = 4;

    if (arr.length < 2) {
      return {
        svg: `<svg class="spark-svg" viewBox="0 0 ${width} ${height}" aria-hidden="true">
          <line x1="${padX}" y1="${height / 2}" x2="${width - padX}" y2="${height / 2}" stroke="var(--border-strong)" stroke-width="1.4" stroke-dasharray="3 3" />
        </svg>`,
        pctChange: null,
      };
    }

    const min = Math.min(...arr);
    const max = Math.max(...arr);
    const span = max - min || min * 0.01 || 1;
    const first = arr[0];
    const last = arr[arr.length - 1];
    const pctChange = first > 0 ? ((last - first) / first) * 100 : 0;

    const strokeColor = pctChange > 0.05 ? "var(--bull)" : pctChange < -0.05 ? "var(--bear)" : "var(--accent-text)";
    const gradId = `spg-${++state.lastSparkId}`;

    const points = arr.map((val, idx) => {
      const x = padX + (idx / (arr.length - 1)) * (width - padX * 2);
      const y = padY + (1 - (val - min) / span) * (height - padY * 2);
      return [x, y];
    });

    const polyStr = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const areaPath =
      `M ${points[0][0].toFixed(1)} ${(height - 1).toFixed(1)} ` +
      points.map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ") +
      ` L ${points[points.length - 1][0].toFixed(1)} ${(height - 1).toFixed(1)} Z`;

    const lastPt = points[points.length - 1];
    const svg = `<svg class="spark-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${strokeColor}" stop-opacity="0.28" />
          <stop offset="100%" stop-color="${strokeColor}" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      <path d="${areaPath}" fill="url(#${gradId})" />
      <polyline points="${polyStr}" fill="none" stroke="${strokeColor}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
      <circle cx="${lastPt[0].toFixed(1)}" cy="${lastPt[1].toFixed(1)}" r="2.4" fill="${strokeColor}" />
    </svg>`;

    return { svg, pctChange };
  }

  // ---------------------------------------------------------------------------
  // Rendering: Weather Card
  // ---------------------------------------------------------------------------

  function renderWeather(payload) {
    const el = document.getElementById("weatherCard");
    const meta = payload.meta || {};
    const regime = payload.market_regime || {};
    const btc = regime.btc || {};
    const eb = regime.eth_btc || {};
    const decision = payload.decision || {};
    const funnel = meta.funnel || {};

    const tf = meta.timeframe || "4H";
    const htf = meta.htf || "1D";

    const gateInfo = GATE_MAP[regime.gate] || { label: regime.gate || "—", cls: "gate-selective" };
    const btcCloud = CLOUD_POS_MAP[btc.cloud_pos] || CLOUD_POS_MAP.UNKNOWN;

    const closeEet = formatEetHm(meta.candle_close_utc || meta.candle_close_eet_hm);
    const liveAge = computeAgeAr(meta.candle_close_utc) || meta.candle_age_ar || "";

    // Decision strip text
    let decIcon = "⏳";
    let decText = "انتظار تأكيد — لا استعجال";
    if (decision.status === "BUY_STAGED") {
      if (decision.execution_mode === "LIMIT_ONLY") {
        decIcon = "⏳";
        decText = `دخول Limit فقط (${decision.primary_symbol || ""})`;
      } else {
        decIcon = "✅";
        decText = `دخول متدرج Spot (${decision.primary_symbol || ""})`;
      }
    } else if (decision.status === "STAY_USDT") {
      decIcon = "🛑";
      decText = "البقاء في USDT";
    } else if (decision.primary_symbol) {
      decText = `الأقرب: ${decision.primary_symbol}`;
    }

    // ETH/BTC dual TF
    const appInfo = APPETITE_MAP[eb.alt_appetite] || APPETITE_MAP.UNKNOWN;
    const ebHtfCloud = CLOUD_POS_MAP[eb.htf_cloud_pos] || CLOUD_POS_MAP.UNKNOWN;
    const eb7d = eb.change_7d_pct;
    const eb7dCls = isFiniteNum(eb7d) ? (eb7d > 0 ? "delta-up" : eb7d < 0 ? "delta-down" : "delta-flat") : "delta-flat";
    const btc24 = btc.change_24h_pct;
    const btc24Cls = isFiniteNum(btc24) ? (btc24 > 0 ? "delta-up" : btc24 < 0 ? "delta-down" : "delta-flat") : "delta-flat";

    const breadthAbove = Math.max(0, Math.min(100, toNum(regime.breadth_above_cloud_pct, 0)));
    const breadthInside = Math.max(0, Math.min(100 - breadthAbove, toNum(regime.breadth_inside_cloud_pct, 0)));
    const breadthBelow = Math.max(0, 100 - breadthAbove - breadthInside);
    const breadthSqz = Math.max(0, Math.min(100, toNum(regime.breadth_squeeze_pct, 0)));

    const scanRatio =
      isFiniteNum(funnel.scanned) && isFiniteNum(funnel.liquid_candidates)
        ? `${funnel.scanned}/${funnel.liquid_candidates}`
        : "";

    el.innerHTML = `
      <div class="weather-top">
        <span class="gate-badge ${gateInfo.cls}">
          <span class="gate-dot" aria-hidden="true"></span>
          <span>بوابة السوق: ${esc(gateInfo.label)}</span>
        </span>
        ${
          closeEet
            ? `<div class="candle-meta">
                <span>إغلاق</span>
                <span class="ltr num">${esc(closeEet)}</span>
                ${liveAge ? `<span class="sep">·</span><span>منذ ${esc(liveAge)}</span>` : ""}
              </div>`
            : ""
        }
      </div>

      <div class="decision-strip">
        <span class="decision-label">
          <span aria-hidden="true">${decIcon}</span>
          <span>${esc(decText)}</span>
        </span>
        ${scanRatio ? `<span class="decision-sub">مسح <span class="ltr num">${esc(scanRatio)}</span></span>` : ""}
      </div>

      <div class="weather-metrics">
        <div class="w-block">
          <div class="w-head">
            <span class="w-label ltr">BTC / USDT</span>
            <span class="pos-chip ${btcCloud.cls}">${esc(btcCloud.short)}</span>
          </div>
          <div class="w-price-row">
            <span class="w-price ltr">${esc(fmtPrice(btc.close))}</span>
            ${isFiniteNum(btc24) ? `<span class="w-delta ltr ${btc24Cls}">${esc(fmtPct(btc24, 2))}</span>` : ""}
          </div>
          <div class="w-sub-grid">
            <span class="w-sub-item">RSI <strong class="ltr num">${isFiniteNum(btc.rsi) ? btc.rsi.toFixed(1) : "—"}</strong></span>
            <span class="w-sub-item">RVOL <strong class="ltr num">${isFiniteNum(btc.rvol) ? btc.rvol.toFixed(2) : "—"}</strong></span>
          </div>
        </div>

        <div class="w-block">
          <div class="w-head">
            <span class="w-label ltr">ETH / BTC</span>
            <span class="pos-chip ${appInfo.cls}">${esc(appInfo.label)}</span>
          </div>
          <div class="w-price-row">
            <span class="w-price ltr">${eb.available ? esc(fmtRatio(eb.close, 5)) : "—"}</span>
            ${eb.available && isFiniteNum(eb7d) ? `<span class="w-delta ltr ${eb7dCls}">${esc(fmtPct(eb7d, 1))}</span>` : ""}
          </div>
          <div class="w-sub-grid">
            <span class="w-sub-item"><span class="ltr">${esc(tf)}</span> <strong>${esc(appInfo.label)}</strong></span>
            <span class="w-sub-item"><span class="ltr">${esc(htf)}</span> <strong class="${ebHtfCloud.cls === "pos-above" ? "delta-up" : ebHtfCloud.cls === "pos-below" ? "delta-down" : ""}">${esc(eb.htf_cloud_pos ? ebHtfCloud.short : "—")}</strong></span>
          </div>
        </div>
      </div>

      <div class="breadth-box" aria-label="اتساع السوق ونسبة الضغط">
        <div class="breadth-track" role="img" aria-label="فوق السحابة ${breadthAbove.toFixed(0)}% داخل ${breadthInside.toFixed(0)}% تحت ${breadthBelow.toFixed(0)}%">
          <div class="b-seg b-above" style="width:${breadthAbove.toFixed(1)}%"></div>
          <div class="b-seg b-inside" style="width:${breadthInside.toFixed(1)}%"></div>
          <div class="b-seg b-below" style="width:${breadthBelow.toFixed(1)}%"></div>
        </div>
        <div class="breadth-legend">
          <span class="b-stat"><span class="b-dot above"></span>اتساع (فوق) <strong class="ltr num">${breadthAbove.toFixed(0)}%</strong></span>
          <span class="b-stat"><span class="b-dot inside"></span>داخل <strong class="ltr num">${breadthInside.toFixed(0)}%</strong></span>
          <span class="b-stat"><span class="b-dot sqz"></span>ضغط Squeeze <strong class="ltr num">${breadthSqz.toFixed(0)}%</strong></span>
        </div>
      </div>
    `;
  }

  // ---------------------------------------------------------------------------
  // Rendering: Candidates Tab (#1–#6)
  // ---------------------------------------------------------------------------

  function renderCandidates(payload) {
    const listEl = document.getElementById("candidatesList");
    const rejectedEl = document.getElementById("rejectedSection");
    const meta = payload.meta || {};
    const htf = meta.htf || "1D";
    const minRr = toNum(meta.min_rr_net, 1.75);
    const ordered = getOrderedCandidates(payload);

    document.getElementById("candidatesCount").textContent = String(ordered.length);

    if (!ordered.length) {
      listEl.innerHTML = `
        <div class="empty-card">
          <h3 class="empty-title">لا توجد فرص مفحوصة حالياً</h3>
          <p class="empty-desc">${esc(payload.decision?.reason_ar || "السوق في حالة هدوء أو وضع دفاعي. راجع تبويب الرادار لمتابعة العملات القريبة من التكوين.")}</p>
        </div>
      `;
    } else {
      listEl.innerHTML = ordered
        .map((c, idx) => renderCandidateCard(c, idx + 1, htf, minRr, payload.decision?.primary_symbol))
        .join("");

      listEl.querySelectorAll(".cand-card").forEach((card) => {
        card.addEventListener("click", (e) => {
          const sym = card.dataset.symbol;
          const cand = ordered.find((x) => x.symbol === sym);
          if (!cand) return;
          const clickedCalc = Boolean(e.target.closest("[data-open-calc]"));
          haptic("light");
          openDrawer(cand, clickedCalc ? "calc" : "details");
        });
      });
    }

    // Rejected list (exclude already shown candidates)
    const shownSet = new Set(ordered.map((c) => c.symbol));
    const extRejected = (payload.rejected || []).filter((r) => !shownSet.has(r.symbol));
    if (extRejected.length > 0) {
      rejectedEl.hidden = false;
      rejectedEl.innerHTML = `
        <details class="rejected-details">
          <summary>
            <span>🛡 مستبعد بالحماية (${extRejected.length})</span>
            <span style="font-size:11px;opacity:0.8">عرض ▾</span>
          </summary>
          <div class="rejected-list">
            ${extRejected
              .map(
                (r) => `
                <div class="rejected-item">
                  <span class="rejected-sym ltr">${esc(r.symbol)}</span>
                  <span class="rejected-reason">${esc(r.reason_ar || "مستبعد")}</span>
                </div>`
              )
              .join("")}
          </div>
        </details>
      `;
    } else {
      rejectedEl.hidden = true;
      rejectedEl.innerHTML = "";
    }
  }

  function renderCandidateCard(c, rank, htf, minRr, primarySym) {
    const { base, quote } = splitSymbol(c.symbol);
    const plan = c.plan || {};
    const depth = c.depth || {};
    const score = Math.max(0, Math.min(7, toNum(c.score, 0)));
    const scoreTier = score >= 6 ? "high" : score >= 4 ? "mid" : "low";
    const isPrimary = c.symbol === primarySym && c.verdict === "BUY_STAGED";

    const deltaInfo = DELTA_MAP[c.delta_status] || null;
    const setupText = SETUP_MAP[c.setup] || c.setup || "مراقبة";
    const counterHtf = isCounterHtf(c, htf);
    const chasing = isChasing(c, minRr);

    const verdictCls =
      c.verdict === "BUY_STAGED"
        ? "tag-setup-buy"
        : c.verdict === "REJECTED"
          ? "tag-setup-rej"
          : "tag-setup-wait";
    const verdictEmoji =
      c.verdict === "BUY_STAGED" ? "✅" : c.verdict === "REJECTED" ? "🚫" : "⏳";

    // Sparkline
    const { svg: sparkSvg, pctChange: sparkPct } = buildSparklineSvg(c.sparkline_48);
    const sparkPctCls =
      isFiniteNum(sparkPct) && sparkPct > 0.05
        ? "delta-up"
        : isFiniteNum(sparkPct) && sparkPct < -0.05
          ? "delta-down"
          : "delta-flat";

    // Depth ratio
    let depthHtml = `<span class="depth-mini-top"><span>العمق</span><span>غير متاح</span></span>`;
    if (depth.ok && isFiniteNum(depth.bid_ask_ratio)) {
      const cov = toNum(depth.coverage_pct, 0);
      const covLbl = !depth.coverage_incomplete && cov >= 1.9 ? "±2%" : `±${cov.toFixed(1)}% (ناقص)`;
      const ratio = depth.bid_ask_ratio;
      const ratioCls = ratio >= 1.05 ? "delta-up" : ratio < 0.9 ? "delta-down" : "delta-flat";
      const bidShare = Math.max(8, Math.min(92, (ratio / (ratio + 1)) * 100));
      depthHtml = `
        <div class="depth-mini-top">
          <span>عمق <span class="ltr">${esc(covLbl)}</span></span>
          <span class="depth-ratio-val ltr ${ratioCls}">${ratio.toFixed(2)}x</span>
        </div>
        <div class="depth-bar" title="نسبة طلبات الشراء إلى البيع">
          <div class="depth-bar-bid" style="width:${bidShare.toFixed(1)}%"></div>
          <div class="depth-bar-ask" style="width:${(100 - bidShare).toFixed(1)}%"></div>
        </div>
      `;
    }

    // Score dots
    const dotsHtml = Array.from({ length: 7 }, (_, i) =>
      `<span class="score-dot ${i < score ? `on ${scoreTier}` : ""}"></span>`
    ).join("");

    // Targets & Entry
    const eLo = Array.isArray(plan.entry_zone) ? plan.entry_zone[0] : null;
    const eHi = Array.isArray(plan.entry_zone) ? plan.entry_zone[1] : null;
    const dca = Array.isArray(plan.dca_split) ? `${plan.dca_split[0]}/${plan.dca_split[1]}` : "50/50";
    const t1 = Array.isArray(plan.targets) ? plan.targets[0] : null;
    const t2 = Array.isArray(plan.targets) ? plan.targets[1] : null;
    const rrBlend = plan.rr_blended_net;
    const rrCls =
      !isFiniteNum(rrBlend) ? "" : rrBlend >= minRr ? "good" : rrBlend >= 1.6 ? "ok" : "weak";

    const chg24 = c.change_24h_pct;
    const chg24Cls = isFiniteNum(chg24) ? (chg24 > 0 ? "delta-up" : chg24 < 0 ? "delta-down" : "delta-flat") : "delta-flat";

    // Optional note
    let noteHtml = "";
    if (c.verdict === "REJECTED" && c.reject_reason_ar) {
      noteHtml = `<div class="cand-note is-rej"><strong>استبعاد:</strong> ${esc(c.reject_reason_ar)}</div>`;
    } else if (plan.missing_trigger_ar) {
      noteHtml = `<div class="cand-note"><strong>الناقص:</strong> ${esc(plan.missing_trigger_ar)}</div>`;
    }

    return `
      <article class="cand-card ${isPrimary ? "is-primary" : ""} ${c.verdict === "REJECTED" ? "is-rejected" : ""}" data-symbol="${esc(c.symbol)}" tabindex="0" role="button" aria-label="عرض تفاصيل وحاسبة المخاطرة للعملة ${esc(c.symbol)}">
        <div class="cand-header">
          <div class="cand-id">
            <span class="rank-badge ltr ${rank === 1 && c.verdict === "BUY_STAGED" ? "is-top" : ""}">#${rank}</span>
            <span class="sym-title ltr">${esc(base)}<span class="sym-quote">${quote ? `/${esc(quote)}` : ""}</span></span>
            ${c.is_watchlist ? `<span class="wl-star" title="قائمة المتابعة">⭐</span>` : ""}
            ${deltaInfo ? `<span class="delta-badge ${deltaInfo.cls}">${esc(deltaInfo.label)}</span>` : ""}
          </div>
          <div class="score-wrap">
            <span class="score-pill ltr score-${scoreTier}">${score}/7</span>
            <div class="score-dots" aria-hidden="true">${dotsHtml}</div>
          </div>
        </div>

        <div class="cand-tags">
          <span class="tag ${verdictCls}">${verdictEmoji} ${esc(setupText)}</span>
          ${counterHtf ? `<span class="tag tag-danger">⚠️ عكس <span class="ltr">${esc(htf)}</span></span>` : ""}
          ${chasing ? `<span class="tag tag-warn">⚠️ مطاردة</span>` : ""}
          ${c.is_volume_climax ? `<span class="tag tag-warn">⚠️ ذروة فوليوم</span>` : ""}
        </div>

        <div class="cand-visual-row">
          <div class="price-depth-col">
            <div class="cand-price-line">
              <span class="cand-price ltr">${esc(fmtPrice(c.price))}</span>
              ${isFiniteNum(chg24) ? `<span class="cand-24h ltr ${chg24Cls}">${esc(fmtPct(chg24, 2))}</span>` : ""}
            </div>
            <div class="depth-mini">${depthHtml}</div>
          </div>
          <div class="spark-box">
            ${sparkSvg}
            <div class="spark-meta">
              <span>48B</span>
              <span class="ltr ${sparkPctCls}">${sparkPct !== null ? esc(fmtPct(sparkPct, 1)) : "—"}</span>
            </div>
          </div>
        </div>

        <div class="plan-grid">
          <div class="plan-cell">
            <span class="plan-cell-label"><span>دخول</span><span class="ltr num">${esc(dca)}</span></span>
            <span class="plan-cell-val ltr">${esc(fmtPrice(eLo))} – ${esc(fmtPrice(eHi))}</span>
          </div>
          <div class="plan-cell">
            <span class="plan-cell-label"><span>إبطال</span><span class="ltr num delta-down">${isFiniteNum(plan.risk_pct) ? `-${plan.risk_pct.toFixed(1)}%` : "—"}</span></span>
            <span class="plan-cell-val is-bear ltr">${esc(fmtPrice(plan.invalidation))}</span>
          </div>
          <div class="plan-cell">
            <span class="plan-cell-label"><span>هدف 1 (T1)</span><span class="ltr num delta-up">${isFiniteNum(plan.target_1_pct) ? esc(fmtPct(plan.target_1_pct, 1)) : "—"}</span></span>
            <span class="plan-cell-val is-bull ltr">${esc(fmtPrice(t1))}</span>
          </div>
          <div class="plan-cell">
            <span class="plan-cell-label"><span>هدف 2 (T2)</span><span class="ltr num delta-up">${isFiniteNum(plan.target_2_pct) ? esc(fmtPct(plan.target_2_pct, 1)) : "—"}</span></span>
            <span class="plan-cell-val is-bull ltr">${esc(fmtPrice(t2))}</span>
          </div>
        </div>

        <div class="plan-rr-bar">
          <div class="rr-info">
            <span class="rr-main">R:R مدمج <strong class="ltr ${rrCls}">${isFiniteNum(rrBlend) ? rrBlend.toFixed(2) : "—"}</strong></span>
            ${
              chasing && isFiniteNum(plan.live_rr_blended_net)
                ? `<span class="rr-sub">حي: <span class="ltr num">${plan.live_rr_blended_net.toFixed(2)}</span></span>`
                : `<span class="rr-sub">RS BTC <span class="ltr num">${esc(fmtPct(c.rs?.rs_7d_pct, 1))}</span></span>`
            }
          </div>
          <span class="calc-cta" data-open-calc="1">حاسبة المخاطرة ←</span>
        </div>

        ${noteHtml}
      </article>
    `;
  }

  // ---------------------------------------------------------------------------
  // Rendering: Radar Groups Tab
  // ---------------------------------------------------------------------------

  function buildCoinLookup(payload) {
    const map = new Map();
    (payload.top_coins_summary || []).forEach((coin) => {
      map.set(coin.symbol, coin);
    });
    const candMap = new Map();
    (payload.candidates || []).forEach((c) => {
      candMap.set(c.symbol, c);
    });
    return { coinMap: map, candMap };
  }

  function renderRadar(payload) {
    const radar = payload.radar_groups || {};
    const { coinMap, candMap } = buildCoinLookup(payload);

    // Unique total count across groups
    const uniqueSyms = new Set();
    RADAR_GROUP_DEFS.forEach((g) => {
      (radar[g.key] || []).forEach((s) => uniqueSyms.add(s));
    });
    document.getElementById("radarCount").textContent = String(uniqueSyms.size);

    // Filter pills
    const pillsEl = document.getElementById("radarPills");
    const pillItems = [
      { key: "all", label: "الكل", count: uniqueSyms.size },
      ...RADAR_GROUP_DEFS.map((g) => ({
        key: g.key,
        label: g.title,
        count: (radar[g.key] || []).length,
      })),
    ];

    pillsEl.innerHTML = pillItems
      .map(
        (p) => `
        <button class="filter-pill ${state.activeRadarFilter === p.key ? "is-active" : ""}" type="button" data-radar-filter="${esc(p.key)}">
          <span>${esc(p.label)}</span>
          <span class="pill-cnt ltr">${p.count}</span>
        </button>`
      )
      .join("");

    pillsEl.querySelectorAll("[data-radar-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic("selection");
        state.activeRadarFilter = btn.dataset.radarFilter;
        renderRadar(state.payload);
      });
    });

    // Groups list
    const groupsEl = document.getElementById("radarGroupsList");
    const query = state.radarSearch.trim().toUpperCase();
    const visibleDefs =
      state.activeRadarFilter === "all"
        ? RADAR_GROUP_DEFS
        : RADAR_GROUP_DEFS.filter((g) => g.key === state.activeRadarFilter);

    const htmlParts = visibleDefs.map((g) => {
      const rawSyms = Array.isArray(radar[g.key]) ? radar[g.key] : [];
      const syms = query ? rawSyms.filter((s) => s.toUpperCase().includes(query)) : rawSyms;

      const bodyHtml =
        syms.length === 0
          ? `<div class="radar-empty">${query ? "لا توجد نتائج مطابقة للبحث" : "لا توجد عملات في هذه المجموعة حالياً"}</div>`
          : `<div class="radar-coins-list">${syms
              .map((sym) => {
                const info = coinMap.get(sym) || {};
                const cand = candMap.get(sym) || null;
                const { base, quote } = splitSymbol(sym);
                const cloudInfo = CLOUD_POS_MAP[info.cloud_pos] || CLOUD_POS_MAP.UNKNOWN;
                const rs7 = info.rs_7d_pct ?? cand?.rs?.rs_7d_pct;
                const rsCls = isFiniteNum(rs7) ? (rs7 > 0 ? "delta-up" : rs7 < 0 ? "delta-down" : "delta-flat") : "delta-flat";
                const price = info.price ?? cand?.price;
                const chg24 = info.change_24h_pct ?? cand?.change_24h_pct;
                const chgCls = isFiniteNum(chg24) ? (chg24 > 0 ? "delta-up" : chg24 < 0 ? "delta-down" : "delta-flat") : "delta-flat";

                const tagTag = cand
                  ? `<span class="rc-cand-tag">فرصة ${cand.score}/7</span>`
                  : "";
                const sqzTag =
                  g.key === "squeeze_coiling" && info.squeeze_bars
                    ? `<span>ضغط ${info.squeeze_bars}ش</span>`
                    : "";
                const rsiTag = isFiniteNum(info.rsi) ? `<span class="ltr">RSI ${info.rsi.toFixed(0)}</span>` : "";

                return `
                  <button class="radar-coin-row ${cand ? "is-clickable" : ""}" type="button" data-radar-sym="${esc(sym)}" ${cand ? "" : 'aria-disabled="false"'}>
                    <div class="rc-left">
                      <span class="pos-chip ${cloudInfo.cls}">${esc(cloudInfo.short)}</span>
                      <div class="rc-sym-wrap">
                        <span class="rc-sym ltr">
                          ${esc(base)}<span class="sym-quote">${quote ? `/${esc(quote)}` : ""}</span>
                          ${info.is_watchlist ? `<span style="font-size:11px">⭐</span>` : ""}
                        </span>
                        <span class="rc-meta">
                          ${tagTag}
                          ${sqzTag}
                          ${rsiTag}
                        </span>
                      </div>
                    </div>
                    <div class="rc-right">
                      <span class="rc-price ltr">${esc(fmtPrice(price))}</span>
                      <span class="rc-badges">
                        ${isFiniteNum(chg24) ? `<span class="ltr ${chgCls}">${esc(fmtPct(chg24, 1))}</span>` : ""}
                        ${isFiniteNum(rs7) ? `<span class="ltr ${rsCls}">RS ${esc(fmtPct(rs7, 1))}</span>` : ""}
                      </span>
                    </div>
                  </button>
                `;
              })
              .join("")}</div>`;

      return `
        <section class="radar-group-card">
          <div class="radar-group-head">
            <h3 class="radar-group-title"><span aria-hidden="true">${g.icon}</span><span>${esc(g.title)}</span></h3>
            <span class="radar-group-sub ltr">${esc(g.sub)} (${syms.length})</span>
          </div>
          ${bodyHtml}
        </section>
      `;
    });

    groupsEl.innerHTML = htmlParts.join("");

    groupsEl.querySelectorAll("[data-radar-sym]").forEach((row) => {
      row.addEventListener("click", () => {
        const sym = row.dataset.radarSym;
        const cand = candMap.get(sym);
        if (cand) {
          haptic("light");
          openDrawer(cand, "calc");
        } else {
          // Open Binance Spot pair safely if coin is watch-only radar item
          haptic("selection");
          const pair = splitSymbol(sym);
          const binancePair = pair.quote ? `${pair.base}_${pair.quote}` : sym;
          openExternalLink(`https://www.binance.com/en/trade/${encodeURIComponent(binancePair)}?type=spot`);
        }
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Rendering: Footer
  // ---------------------------------------------------------------------------

  function renderFooter(payload) {
    const footer = document.getElementById("appFooter");
    const meta = payload.meta || {};
    const funnel = meta.funnel || {};
    const fp = meta.fingerprint ? String(meta.fingerprint).slice(0, 8) : "";
    const minVol = meta.min_volume_usd ? fmtUsdCompact(meta.min_volume_usd) : "";
    const elapsed = isFiniteNum(meta.elapsed_seconds) ? `${meta.elapsed_seconds.toFixed(1)}ث` : "";

    footer.innerHTML = `
      <div class="footer-line">
        ${minVol ? `<span>حد السيولة <span class="ltr num">${esc(minVol)}</span></span><span>·</span>` : ""}
        ${funnel.usdt_trading ? `<span><span class="ltr num">${funnel.usdt_trading}</span> زوج USDT</span>` : ""}
        ${elapsed ? `<span>·</span><span>زمن المسح ${esc(elapsed)}</span>` : ""}
        ${fp ? `<span>·</span><span class="ltr">#${esc(fp)}</span>` : ""}
      </div>
      <div class="footer-line">الأرقام شاملة عمولة Spot والانزلاق التقريبي (<span class="ltr num">0.30%</span> ذهاباً وإياباً) · للأغراض التحليلية فقط</div>
    `;
  }

  // ---------------------------------------------------------------------------
  // Candidate Drawer & Risk Calculator
  // ---------------------------------------------------------------------------

  function openDrawer(candidate, tab = "calc", { source = "4H", meta = null, tradeContext = null } = {}) {
    state.activeCandidate = candidate;
    state.drawerTab = tab;
    state.drawerSource = source === "1H" ? "1H" : "4H";
    state.drawerMeta = meta || null;
    state.drawerTradeContext = tradeContext || null;

    const backdrop = document.getElementById("drawerBackdrop");
    backdrop.hidden = false;
    document.body.classList.add("drawer-open");
    // Next frame transition for smooth slide-up
    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
    });

    try {
      tg?.BackButton?.show?.();
    } catch {
      // Ignore
    }

    renderDrawer();
  }

  function closeDrawer() {
    const backdrop = document.getElementById("drawerBackdrop");
    backdrop.classList.remove("is-open");
    document.body.classList.remove("drawer-open");
    state.activeCandidate = null;
    state.drawerSource = "4H";
    state.drawerMeta = null;
    state.drawerTradeContext = null;
    try {
      tg?.BackButton?.hide?.();
    } catch {
      // Ignore
    }
    setTimeout(() => {
      if (!state.activeCandidate) backdrop.hidden = true;
    }, 240);
  }

  function renderDrawer() {
    const c = state.activeCandidate;
    if (!c) return;

    const isLab1h = state.drawerSource === "1H";
    const tradeContext = state.drawerTradeContext || null;
    const isSnapshotFallback = Boolean(tradeContext && tradeContext.isSnapshotFallback);
    const meta = isLab1h
      ? state.drawerMeta || state.lab1h.radar.data?.meta || {}
      : state.drawerMeta || state.payload?.meta || {};
    const htf = meta.htf || (isLab1h ? "4H" : "1D");
    const minRr = toNum(meta.min_rr_net, 1.75);
    const counterHtf = isCounterHtf(c, htf);
    const chasing = isSnapshotFallback ? false : isChasing(c, minRr);
    const { base, quote } = splitSymbol(c.symbol);
    const setupText = SETUP_MAP[c.setup] || c.setup || "مراقبة";
    const tradeTrackStr = String(tradeContext?.row?.track || "").toUpperCase();
    const isShadowTrade = tradeTrackStr.includes("SHADOW");

    // Header
    document.getElementById("drawerHeaderInfo").innerHTML = `
      <div class="drawer-title-row">
        <h2 id="drawerTitle" class="drawer-title ltr">${esc(base)}${quote ? `<span class="sym-quote">/${esc(quote)}</span>` : ""}</h2>
        ${
          isSnapshotFallback
            ? `<span class="lab1h-pill ${isShadowTrade ? "" : "is-live"} ltr">${isShadowTrade ? "SHADOW" : "LIVE"}</span>`
            : `<span class="score-pill ltr ${c.score >= 6 ? "score-high" : c.score >= 4 ? "score-mid" : "score-low"}">${toNum(c.score)}/7</span>`
        }
        ${isLab1h ? `<span class="tag tag-lab1h">🧪 مختبر 1H — للعرض فقط</span>` : ""}
        ${counterHtf ? `<span class="tag tag-danger">⚠️ عكس <span class="ltr">${esc(htf)}</span></span>` : ""}
        ${chasing ? `<span class="tag tag-warn">⚠️ مطاردة</span>` : ""}
      </div>
      <div class="drawer-sub">
        <span>${esc(setupText)}</span>
        <span>·</span>
        <span>${isSnapshotFallback ? "سعر الإشارة" : "سعر الإغلاق"} <strong class="ltr num">${esc(fmtPrice(c.price))}</strong></span>
      </div>
    `;

    // Inner tabs state
    document.getElementById("drawerTabCalc").classList.toggle("is-active", state.drawerTab === "calc");
    document.getElementById("drawerTabCalc").setAttribute("aria-selected", String(state.drawerTab === "calc"));
    document.getElementById("drawerTabDetails").classList.toggle("is-active", state.drawerTab === "details");
    document.getElementById("drawerTabDetails").setAttribute("aria-selected", String(state.drawerTab === "details"));

    const bodyEl = document.getElementById("drawerBody");
    const tfLabel =
      typeof meta.timeframe === "string" && meta.timeframe.trim()
        ? meta.timeframe.trim().toUpperCase()
        : isLab1h
        ? "1H"
        : "4H";
    const tradeContextBannerHtml = tradeContext
      ? buildDrawerTradeContextHtml(tradeContext, state.drawerSource)
      : "";
    if (state.drawerTab === "calc") {
      renderRiskCalculator(bodyEl, c, htf, counterHtf, chasing);
      const topHtml = [
        isLab1h
          ? `<div class="lab1h-drawer-banner">🧪 <strong>مختبر 1H — للعرض فقط:</strong> حساب استرشادي مستقل ولا يختلط بفرص 4H أو Forward Tracker.</div>`
          : "",
        tradeContextBannerHtml,
      ]
        .filter(Boolean)
        .join("");
      if (topHtml) {
        bodyEl.insertAdjacentHTML("afterbegin", topHtml);
      }
    } else {
      renderCandidateDetails(bodyEl, c, htf, minRr, {
        isLab1h,
        timeframe: tfLabel,
        isSnapshotFallback,
        tradeContextHtml: tradeContextBannerHtml,
      });
    }
    bodyEl.scrollTop = 0;
  }

  function getEntryBasisPrice(plan, basis) {
    const eLo = Array.isArray(plan.entry_zone) ? toNum(plan.entry_zone[0]) : 0;
    const eHi = Array.isArray(plan.entry_zone) ? toNum(plan.entry_zone[1]) : 0;
    if (basis === "high" && eHi > 0) return eHi;
    if (basis === "low" && eLo > 0) return eLo;
    if (basis === "live" && isFiniteNum(plan.live_mid_price) && plan.live_mid_price > 0) {
      return plan.live_mid_price;
    }
    // Weighted harmonic mean matching exact USDT DCA split (w1 at eHi, w2 at eLo)
    const dca = Array.isArray(plan.dca_split) && plan.dca_split.length === 2
      ? [toNum(plan.dca_split[0], 50), toNum(plan.dca_split[1], 50)]
      : [50, 50];
    const w1 = dca[0] / 100;
    const w2 = dca[1] / 100;
    if (eLo > 0 && eHi > 0 && (w1 / eHi + w2 / eLo) > 0) {
      return 1 / ((w1 / eHi) + (w2 / eLo));
    }
    return eHi || eLo || 0;
  }

  function computeRiskMetrics(c, counterHtf) {
    const plan = c.plan || {};
    const cfg = state.calc;
    const entryPrice = getEntryBasisPrice(plan, cfg.entryBasis);
    const inv = toNum(plan.invalidation, 0);
    const t1 = Array.isArray(plan.targets) ? toNum(plan.targets[0], 0) : 0;
    const t2 = Array.isArray(plan.targets) ? toNum(plan.targets[1], 0) : 0;
    const dca = Array.isArray(plan.dca_split) && plan.dca_split.length === 2
      ? [toNum(plan.dca_split[0], 50), toNum(plan.dca_split[1], 50)]
      : [50, 50];

    const riskPct = counterHtf ? toNum(cfg.riskPctCounter, 0.5) : toNum(cfg.riskPctNormal, 1.0);
    const fixedLoss = counterHtf ? toNum(cfg.fixedLossCounter, 5) : toNum(cfg.fixedLossNormal, 10);
    const balance = Math.max(0, toNum(cfg.balance, 1000));
    const maxPosPct = Math.max(5, Math.min(100, toNum(cfg.maxPositionPct, 25)));
    const t1ExitPct = counterHtf ? toNum(cfg.t1ExitCounter, 70) : toNum(cfg.t1ExitNormal, 50);
    const t2ExitPct = Math.max(0, 100 - t1ExitPct);

    const targetMaxLoss = cfg.mode === "fixed" ? Math.max(0, fixedLoss) : balance * (Math.max(0, riskPct) / 100);

    if (entryPrice <= 0 || inv <= 0 || entryPrice <= inv) {
      return { valid: false, reason: "سعر الدخول المختار يجب أن يكون أعلى من سعر الإبطال." };
    }

    const riskRaw = (entryPrice - inv) / entryPrice;
    const riskWithFee = riskRaw + SPOT_ROUND_TRIP_FEE;
    const rawOrderSize = targetMaxLoss / riskWithFee;

    const maxAllocUsd = balance > 0 ? balance * (maxPosPct / 100) : Infinity;
    const exceedsCap = cfg.mode === "percent" && balance > 0 && rawOrderSize > maxAllocUsd;
    const exceedsBalance = cfg.mode === "percent" && balance > 0 && rawOrderSize > balance;
    const isClamped = (exceedsCap || exceedsBalance) && cfg.clampToBalance;
    const orderSizeUsd = isClamped ? Math.min(balance, maxAllocUsd) : rawOrderSize;

    const actualLossUsd = orderSizeUsd * riskWithFee;
    const feeTotalUsd = orderSizeUsd * SPOT_ROUND_TRIP_FEE;

    const eLo = Array.isArray(plan.entry_zone) ? toNum(plan.entry_zone[0], entryPrice) : entryPrice;
    const eHi = Array.isArray(plan.entry_zone) ? toNum(plan.entry_zone[1], entryPrice) : entryPrice;
    const dca1Usd = orderSizeUsd * (dca[0] / 100);
    const dca2Usd = orderSizeUsd * (dca[1] / 100);
    const dca1Qty = eHi > 0 ? dca1Usd / eHi : 0;
    const dca2Qty = eLo > 0 ? dca2Usd / eLo : 0;
    // Exact token quantity: matches sum of DCA tranches when entryBasis === "mid"
    const qtyTotal = cfg.entryBasis === "mid" && eHi > 0 && eLo > 0
      ? (dca1Qty + dca2Qty)
      : (orderSizeUsd / entryPrice);

    const t1Usd = orderSizeUsd * (t1ExitPct / 100);
    const t2Usd = orderSizeUsd * (t2ExitPct / 100);
    const t1NetPnl = t1Usd * (((t1 - entryPrice) / entryPrice) - SPOT_ROUND_TRIP_FEE);
    const t2NetPnl = t2Usd * (((t2 - entryPrice) / entryPrice) - SPOT_ROUND_TRIP_FEE);
    const totalNetPnl = t1NetPnl + t2NetPnl;

    // Breakeven scenario: T1 hits, then remaining T2 stops out at entry (minus fee)
    const t2BreakevenPnl = -t2Usd * SPOT_ROUND_TRIP_FEE;
    const t1AndBeNet = t1NetPnl + t2BreakevenPnl;

    const blendedRr = actualLossUsd > 0 ? totalNetPnl / actualLossUsd : 0;
    const maxConcurrentTrades = riskPct > 0 ? Math.max(1, Math.floor(MAX_PORTFOLIO_HEAT_PCT / riskPct)) : 3;

    return {
      valid: true,
      entryPrice,
      eLo,
      eHi,
      inv,
      t1,
      t2,
      dca,
      t1ExitPct,
      t2ExitPct,
      riskPct,
      fixedLoss,
      balance,
      maxPosPct,
      maxAllocUsd,
      maxConcurrentTrades,
      targetMaxLoss,
      actualLossUsd,
      feeTotalUsd,
      riskWithFeePct: riskWithFee * 100,
      rawOrderSize,
      orderSizeUsd,
      exceedsCap,
      exceedsBalance,
      isClamped,
      qtyTotal,
      dca1Usd,
      dca2Usd,
      dca1Qty,
      dca2Qty,
      t1Usd,
      t2Usd,
      t1NetPnl,
      t2NetPnl,
      totalNetPnl,
      t1AndBeNet,
      blendedRr,
    };
  }

  function renderRiskCalculator(container, c, htf, counterHtf, chasing) {
    const cfg = state.calc;
    const plan = c.plan || {};
    const riskPct = counterHtf ? cfg.riskPctCounter : cfg.riskPctNormal;
    const fixedLoss = counterHtf ? cfg.fixedLossCounter : cfg.fixedLossNormal;
    const t1ExitPct = counterHtf ? cfg.t1ExitCounter : cfg.t1ExitNormal;
    const maxPosPct = toNum(cfg.maxPositionPct, 25);
    const hasLive = isFiniteNum(plan.live_mid_price) && plan.live_mid_price > toNum(plan.invalidation, 0);

    const riskPresets = [0.25, 0.5, 1.0, 1.5, 2.0];
    const t1Presets = [50, 70, 100];
    const capPresets = [25, 30, 50, 100];

    container.innerHTML = `
      ${
        counterHtf
          ? `<div class="calc-banner-warn calc-banner-danger">
              <span>⚠️</span>
              <span><strong>عكس اتجاه ${esc(htf)}:</strong> تم ضبط المخاطرة الافتراضية على <span class="ltr num">0.5%</span> وجني الأرباح عند T1 على <span class="ltr num">70%</span> لحماية رأس المال.</span>
            </div>`
          : ""
      }
      ${
        chasing
          ? `<div class="calc-banner-warn">
              <span>⚠️</span>
              <span>السعر الحي أعلى من منطقة الدخول. يُنصح باستخدام أوامر <strong>Limit</strong> فقط داخل النطاق لتجنب تقليص الـ R:R.</span>
            </div>`
          : ""
      }

      <div class="calc-section">
        <div class="calc-sec-title">
          <span>تحديد المخاطرة</span>
          <small>${counterHtf ? `موصى: 0.5% (عكس ${esc(htf)})` : "موصى: 1.0% (طبيعي)"} · سقف مفتوح ${MAX_PORTFOLIO_HEAT_PCT}%</small>
        </div>

        <div class="mode-toggle" role="group" aria-label="طريقة حساب المخاطرة">
          <button class="mode-btn ${cfg.mode === "percent" ? "is-active" : ""}" type="button" data-calc-mode="percent">رصيد المحفظة (%)</button>
          <button class="mode-btn ${cfg.mode === "fixed" ? "is-active" : ""}" type="button" data-calc-mode="fixed">أقصى خسارة ثابتة ($)</button>
        </div>

        ${
          cfg.mode === "percent"
            ? `<div class="input-row">
                <label class="field">
                  <span class="field-label">رصيد المحفظة</span>
                  <span class="field-input-wrap">
                    <input id="calcBalance" class="field-input" type="number" inputmode="decimal" min="1" step="any" value="${esc(cfg.balance)}" />
                    <span class="field-unit">$</span>
                  </span>
                </label>
                <label class="field">
                  <span class="field-label">نسبة المخاطرة</span>
                  <span class="field-input-wrap">
                    <input id="calcRiskPct" class="field-input" type="number" inputmode="decimal" min="0.05" max="20" step="0.05" value="${esc(riskPct)}" />
                    <span class="field-unit">%</span>
                  </span>
                </label>
              </div>
              <div class="preset-row">
                ${riskPresets
                  .map(
                    (p) =>
                      `<button class="preset-pill ltr ${Math.abs(toNum(riskPct) - p) < 0.001 ? "is-active" : ""}" type="button" data-risk-preset="${p}">${p}%</button>`
                  )
                  .join("")}
              </div>
              <div class="preset-row" style="margin-top:6px" aria-label="سقف حجم المركز الواحد">
                <span style="font-size:11px;color:var(--tg-hint);align-self:center;margin-left:2px">سقف العملة:</span>
                ${capPresets
                  .map(
                    (p) =>
                      `<button class="preset-pill ltr ${Number(maxPosPct) === p ? "is-active" : ""}" type="button" data-cap-preset="${p}">${p}%</button>`
                  )
                  .join("")}
              </div>`
            : `<label class="field">
                <span class="field-label">أقصى خسارة مسموحة في الصفقة (شامل العمولة)</span>
                <span class="field-input-wrap">
                  <input id="calcFixedLoss" class="field-input" type="number" inputmode="decimal" min="1" step="any" value="${esc(fixedLoss)}" />
                  <span class="field-unit">$</span>
                </span>
              </label>`
        }
      </div>

      <div class="calc-section">
        <div class="calc-sec-title">
          <span>سعر الدخول &amp; جني الأرباح عند T1</span>
        </div>
        <div class="preset-row" aria-label="سعر الدخول المرجعي">
          <button class="preset-pill ${cfg.entryBasis === "mid" ? "is-active" : ""}" type="button" data-basis="mid">متوسط DCA</button>
          <button class="preset-pill ${cfg.entryBasis === "high" ? "is-active" : ""}" type="button" data-basis="high">أعلى النطاق</button>
          <button class="preset-pill ${cfg.entryBasis === "low" ? "is-active" : ""}" type="button" data-basis="low">أدنى النطاق</button>
          ${hasLive ? `<button class="preset-pill ${cfg.entryBasis === "live" ? "is-active" : ""}" type="button" data-basis="live">الحي (${esc(fmtPrice(plan.live_mid_price))})</button>` : ""}
        </div>
        <div class="preset-row" aria-label="نسبة الخروج عند الهدف الأول">
          <span style="font-size:11px;color:var(--tg-hint);align-self:center;margin-left:2px">خروج T1:</span>
          ${t1Presets
            .map(
              (p) =>
                `<button class="preset-pill ltr ${Number(t1ExitPct) === p ? "is-active" : ""}" type="button" data-t1-preset="${p}">${p}% / ${100 - p}%</button>`
            )
            .join("")}
        </div>
      </div>

      <div id="calcResults"></div>
    `;

    const resultsEl = container.querySelector("#calcResults");
    const updateResults = () => {
      const m = computeRiskMetrics(c, counterHtf);
      if (!m.valid) {
        resultsEl.innerHTML = `<div class="calc-banner-warn calc-banner-danger"><span>⚠️</span><span>${esc(m.reason)}</span></div>`;
        return;
      }

      const pctOfBal = m.balance > 0 && cfg.mode === "percent" ? (m.orderSizeUsd / m.balance) * 100 : null;
      const { base } = splitSymbol(c.symbol);

      resultsEl.innerHTML = `
        <div class="calc-section">
          <div class="calc-hero">
            <div class="calc-hero-main">
              <span class="calc-hero-label">حجم الصفقة (Spot USDT)</span>
              <span class="calc-hero-val ltr">${esc(fmtUsd(m.orderSizeUsd, 2))}</span>
              <span class="calc-hero-sub ltr">${esc(fmtQty(m.qtyTotal))} ${esc(base)}${pctOfBal !== null ? ` · ${pctOfBal.toFixed(0)}% of balance` : ""}</span>
            </div>
            <div style="text-align:left">
              <div class="calc-hero-label">المخاطرة عند الإبطال</div>
              <div class="pnl-neg ltr num" style="font-size:15px">${esc(fmtUsd(-m.actualLossUsd, 2))}</div>
              <div class="calc-hero-sub ltr">-${m.riskWithFeePct.toFixed(2)}% (incl. 0.3% fee)</div>
            </div>
          </div>

          ${
            m.exceedsCap || m.exceedsBalance
              ? `<label class="clamp-toggle">
                  <span>الحجم المطلوب (<span class="ltr num">${esc(fmtUsd(m.rawOrderSize, 0))}</span>) يتجاوز سقف المركز (<span class="ltr num">${m.maxPosPct}%</span> = <span class="ltr num">${esc(fmtUsd(m.maxAllocUsd, 0))}</span>) — تقييد تلقائي؟</span>
                  <input id="calcClamp" type="checkbox" ${cfg.clampToBalance ? "checked" : ""} />
                </label>`
              : ""
          }
          ${
            cfg.mode === "percent"
              ? `<div style="font-size:11px;color:var(--tg-hint);margin-top:4px">🛡 سقف المخاطرة المفتوحة للمحفظة: <strong class="ltr">${MAX_PORTFOLIO_HEAT_PCT}%</strong> (بحد أقصى <strong class="ltr">${m.maxConcurrentTrades}</strong> صفقات متزامنة بهذه المخاطرة)</div>`
              : ""
          }

          <div class="calc-sec-title" style="margin-top:4px">
            <span>تقسيم الدخول (DCA)</span>
            <span class="ltr num" style="font-size:11px;color:var(--tg-hint)">${m.dca[0]}/${m.dca[1]} · avg ${esc(fmtPrice(m.entryPrice))}</span>
          </div>
          <div class="split-list">
            <div class="split-row">
              <div class="split-row-left">
                <span class="split-row-title">الدفعة 1 (${m.dca[0]}%)</span>
                <span class="split-row-sub">سعر Limit: <span class="ltr num">${esc(fmtPrice(m.eHi))}</span></span>
              </div>
              <div class="split-row-right">
                <span class="ltr">${esc(fmtUsd(m.dca1Usd, 2))}</span>
                <span class="split-row-sub ltr">${esc(fmtQty(m.dca1Qty))} ${esc(base)}</span>
              </div>
            </div>
            <div class="split-row">
              <div class="split-row-left">
                <span class="split-row-title">الدفعة 2 (${m.dca[1]}%)</span>
                <span class="split-row-sub">سعر Limit: <span class="ltr num">${esc(fmtPrice(m.eLo))}</span></span>
              </div>
              <div class="split-row-right">
                <span class="ltr">${esc(fmtUsd(m.dca2Usd, 2))}</span>
                <span class="split-row-sub ltr">${esc(fmtQty(m.dca2Qty))} ${esc(base)}</span>
              </div>
            </div>
          </div>

          <div class="calc-sec-title" style="margin-top:2px">
            <span>صافي الربح والخسارة المتوقع (P&amp;L)</span>
            <span class="ltr num" style="font-size:11px;color:var(--tg-hint)">Fee+Slip ~${esc(fmtUsd(m.feeTotalUsd, 2))}</span>
          </div>
          <div class="split-list">
            <div class="split-row">
              <div class="split-row-left">
                <span class="split-row-title">الهدف الأول T1 (${m.t1ExitPct}%)</span>
                <span class="split-row-sub">عند <span class="ltr num">${esc(fmtPrice(m.t1))}</span></span>
              </div>
              <div class="split-row-right">
                <span class="ltr ${m.t1NetPnl >= 0 ? "pnl-pos" : "pnl-neg"}">${m.t1NetPnl >= 0 ? "+" : ""}${esc(fmtUsd(m.t1NetPnl, 2))}</span>
                <span class="split-row-sub ltr">${esc(fmtUsd(m.t1Usd, 0))} exit</span>
              </div>
            </div>
            ${
              m.t2ExitPct > 0
                ? `<div class="split-row">
                    <div class="split-row-left">
                      <span class="split-row-title">الهدف الثاني T2 (${m.t2ExitPct}%)</span>
                      <span class="split-row-sub">عند <span class="ltr num">${esc(fmtPrice(m.t2))}</span></span>
                    </div>
                    <div class="split-row-right">
                      <span class="ltr ${m.t2NetPnl >= 0 ? "pnl-pos" : "pnl-neg"}">${m.t2NetPnl >= 0 ? "+" : ""}${esc(fmtUsd(m.t2NetPnl, 2))}</span>
                      <span class="split-row-sub ltr">${esc(fmtUsd(m.t2Usd, 0))} exit</span>
                    </div>
                  </div>`
                : ""
            }
            <div class="split-row" style="background:var(--surface-2);border-color:var(--border-strong)">
              <div class="split-row-left">
                <span class="split-row-title">إجمالي صافي الربح (T1 + T2)</span>
                <span class="split-row-sub">العائد الصافي الفعلي: <span class="ltr num">${m.blendedRr.toFixed(2)}R</span></span>
              </div>
              <div class="split-row-right">
                <span class="ltr ${m.totalNetPnl >= 0 ? "pnl-pos" : "pnl-neg"}" style="font-size:14px">${m.totalNetPnl >= 0 ? "+" : ""}${esc(fmtUsd(m.totalNetPnl, 2))}</span>
                ${
                  m.t2ExitPct > 0
                    ? `<span class="split-row-sub">T1+تأمين دخول: <span class="ltr">${m.t1AndBeNet >= 0 ? "+" : ""}${esc(fmtUsd(m.t1AndBeNet, 2))}</span></span>`
                    : ""
                }
              </div>
            </div>
          </div>
        </div>
      `;

      const clampEl = resultsEl.querySelector("#calcClamp");
      if (clampEl) {
        clampEl.addEventListener("change", () => {
          state.calc.clampToBalance = clampEl.checked;
          savePrefs();
          updateResults();
        });
      }
    };

    // Wire inputs
    container.querySelectorAll("[data-calc-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic("selection");
        state.calc.mode = btn.dataset.calcMode;
        savePrefs();
        renderDrawer();
      });
    });

    const balInput = container.querySelector("#calcBalance");
    if (balInput) {
      balInput.addEventListener("input", () => {
        state.calc.balance = Math.max(0, Number(balInput.value) || 0);
        savePrefs();
        updateResults();
      });
    }

    const riskInput = container.querySelector("#calcRiskPct");
    if (riskInput) {
      riskInput.addEventListener("input", () => {
        const val = Math.max(0, Math.min(20, Number(riskInput.value) || 0));
        if (counterHtf) state.calc.riskPctCounter = val;
        else state.calc.riskPctNormal = val;
        savePrefs();
        container.querySelectorAll("[data-risk-preset]").forEach((p) => {
          p.classList.toggle("is-active", Math.abs(Number(p.dataset.riskPreset) - val) < 0.001);
        });
        updateResults();
      });
    }

    const fixedInput = container.querySelector("#calcFixedLoss");
    if (fixedInput) {
      fixedInput.addEventListener("input", () => {
        const val = Math.max(0, Number(fixedInput.value) || 0);
        if (counterHtf) state.calc.fixedLossCounter = val;
        else state.calc.fixedLossNormal = val;
        savePrefs();
        updateResults();
      });
    }

    container.querySelectorAll("[data-risk-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic("selection");
        const val = Number(btn.dataset.riskPreset);
        if (counterHtf) state.calc.riskPctCounter = val;
        else state.calc.riskPctNormal = val;
        savePrefs();
        renderDrawer();
      });
    });

    container.querySelectorAll("[data-cap-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic("selection");
        state.calc.maxPositionPct = Number(btn.dataset.capPreset);
        savePrefs();
        renderDrawer();
      });
    });

    container.querySelectorAll("[data-basis]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic("selection");
        state.calc.entryBasis = btn.dataset.basis;
        savePrefs();
        renderDrawer();
      });
    });

    container.querySelectorAll("[data-t1-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic("selection");
        const val = Number(btn.dataset.t1Preset);
        if (counterHtf) state.calc.t1ExitCounter = val;
        else state.calc.t1ExitNormal = val;
        savePrefs();
        renderDrawer();
      });
    });

    updateResults();
  }

  function renderCandidateDetails(
    container,
    c,
    htf,
    minRr,
    { isLab1h = false, timeframe = "", isSnapshotFallback = false, tradeContextHtml = "" } = {}
  ) {
    const plan = c.plan || {};
    const depth = c.depth || {};
    const mtf = c.mtf || {};
    const ltf = c.ltf || {};
    const checks = c.score_checks || {};
    const { svg: bigSpark, pctChange: sparkPct } = isSnapshotFallback
      ? { svg: "", pctChange: null }
      : buildSparklineSvg(c.sparkline_48, { width: 320, height: 76 });
    const pair = splitSymbol(c.symbol);
    const binanceUrl = `https://www.binance.com/en/trade/${encodeURIComponent(pair.quote ? `${pair.base}_${pair.quote}` : c.symbol)}?type=spot`;

    const warnings = [];
    if (plan.htf_ceiling?.price != null) {
      warnings.push(`قاع سحابة <span class="ltr">${esc(htf)}</span> عند <span class="ltr num">${esc(fmtPrice(plan.htf_ceiling.price))}</span> ${plan.htf_ceiling.before_t1 ? "قبل T1" : "قبل T2"}`);
    }
    if (plan.nearby_resistance?.price != null) {
      warnings.push(`مقاومة قريبة عند <span class="ltr num">${esc(fmtPrice(plan.nearby_resistance.price))}</span> (<span class="ltr num">${esc(fmtPct(plan.nearby_resistance.dist_pct, 1))}</span>)`);
    }
    if (plan.ask_wall_blocking && plan.blocking_ask_wall?.price != null) {
      warnings.push(`جدار بيع عند <span class="ltr num">${esc(fmtPrice(plan.blocking_ask_wall.price))}</span> (<span class="ltr num">${esc(fmtUsdCompact(plan.blocking_ask_wall.usdt))}</span>) قبل T1`);
    }
    if (depth.ok && depth.coverage_incomplete) {
      warnings.push(`تغطية دفتر الطلبات غير مكتملة (<span class="ltr">±${toNum(depth.coverage_pct, 0).toFixed(2)}%</span> بدلاً من ±2%)`);
    }
    if (ltf.available && !ltf.ok && ltf.note_ar) {
      warnings.push(esc(ltf.note_ar));
    }

    const cov = toNum(depth.coverage_pct, 0);
    const covIncomplete = Boolean(depth.coverage_incomplete);
    const covLbl = !covIncomplete && cov >= 1.9 ? "±2%" : cov > 0 ? `±${cov.toFixed(2)}% (ناقص)` : "±2%";
    const displayBidUsd = covIncomplete ? depth.bid_usdt_band : depth.bid_usdt_2pct;
    const displayAskUsd = covIncomplete ? depth.ask_usdt_band : depth.ask_usdt_2pct;
    const trackLabel = c.track === "TREND" ? "مسار الاتجاه" : c.track === "ACCUMULATION" ? "مسار التجميع المبكر" : "مراقبة";

    const tfTitle = isLab1h ? "1H" : (timeframe || "4H");
    const eLo = Array.isArray(plan.entry_zone) && isFiniteNum(plan.entry_zone[0]) ? plan.entry_zone[0] : null;
    const eHi = Array.isArray(plan.entry_zone) && isFiniteNum(plan.entry_zone[1]) ? plan.entry_zone[1] : null;
    const entryZoneTxt = eLo !== null && eHi !== null ? `${fmtPrice(eLo)} – ${fmtPrice(eHi)}` : "—";
    const invPx = isFiniteNum(plan.invalidation) ? plan.invalidation : null;
    const t1Px = Array.isArray(plan.targets) && isFiniteNum(plan.targets[0]) ? plan.targets[0] : null;
    const t2Px = Array.isArray(plan.targets) && isFiniteNum(plan.targets[1]) ? plan.targets[1] : null;
    const dcaTxt =
      Array.isArray(plan.dca_split) &&
      plan.dca_split.length === 2 &&
      isFiniteNum(plan.dca_split[0]) &&
      isFiniteNum(plan.dca_split[1])
        ? `${Math.round(plan.dca_split[0])}/${Math.round(plan.dca_split[1])}`
        : "";
    const exitTxt =
      Array.isArray(plan.exit_split) &&
      plan.exit_split.length === 2 &&
      isFiniteNum(plan.exit_split[0]) &&
      isFiniteNum(plan.exit_split[1])
        ? `${Math.round(plan.exit_split[0])}/${Math.round(plan.exit_split[1])}`
        : "";
    const missingTrigger = typeof plan.missing_trigger_ar === "string" ? plan.missing_trigger_ar.trim() : "";
    const rawStatus = String(c.verdict || c.action || "").trim().toUpperCase();
    const verdictLabel =
      {
        BUY_STAGED: "دخول مجزّأ",
        WAIT_TRIGGER: "انتظار تأكيد",
        REJECTED: "مرفوضة",
        WATCH: "مراقبة",
        MONITOR: "مراقبة",
      }[rawStatus] || (rawStatus ? rawStatus : "مراقبة");

    const hasAnyPlanLevel = eLo !== null || invPx !== null || t1Px !== null || t2Px !== null;
    const lab1hBannerHtml = isLab1h
      ? `<div class="lab1h-drawer-banner">
          🧪 <strong>مختبر 1H — للعرض فقط:</strong> بيانات فريم 1H المستقل (معزول تماماً عن فرص 4H وForward Tracker).
        </div>`
      : "";
    const planBodyHtml = hasAnyPlanLevel
      ? `<div class="kv-list">
          <div class="kv-row"><span class="kv-k">نطاق الدخول${dcaTxt ? ` (<span class="ltr">${esc(dcaTxt)}</span>)` : ""}</span><span class="kv-v ltr">${esc(entryZoneTxt)}</span></div>
          <div class="kv-row"><span class="kv-k">سعر الإلغاء (الوقف)</span><span class="kv-v ltr ${invPx !== null ? "delta-down" : ""}">${esc(invPx !== null ? fmtPrice(invPx) : "—")}${invPx !== null && isFiniteNum(plan.risk_pct) ? ` (-${Math.abs(plan.risk_pct).toFixed(2)}%)` : ""}</span></div>
          <div class="kv-row"><span class="kv-k">الهدف الأول (<span class="ltr">T1</span>)</span><span class="kv-v ltr ${t1Px !== null ? "delta-up" : ""}">${esc(t1Px !== null ? fmtPrice(t1Px) : "—")}${t1Px !== null && isFiniteNum(plan.target_1_pct) ? ` (${esc(fmtPct(plan.target_1_pct, 2))})` : ""}</span></div>
          <div class="kv-row"><span class="kv-k">الهدف الثاني (<span class="ltr">T2</span>)</span><span class="kv-v ltr ${t2Px !== null ? "delta-up" : ""}">${esc(t2Px !== null ? fmtPrice(t2Px) : "—")}${t2Px !== null && isFiniteNum(plan.target_2_pct) ? ` (${esc(fmtPct(plan.target_2_pct, 2))})` : ""}</span></div>
          ${
            missingTrigger
              ? `<div class="kv-row lab1h-missing-row"><span class="kv-k">الشرط الناقص</span><span class="kv-v">${esc(missingTrigger)}</span></div>`
              : ""
          }
        </div>`
      : `<div class="kv-list">
          <div class="kv-row"><span class="kv-k">الحالة</span><span class="kv-v">لا توجد مستويات دخول وأهداف محسوبة لهذه العملة حالياً.</span></div>
          ${
            missingTrigger
              ? `<div class="kv-row lab1h-missing-row"><span class="kv-k">الشرط الناقص</span><span class="kv-v">${esc(missingTrigger)}</span></div>`
              : ""
          }
        </div>`;

    const planSectionHtml = `
      ${lab1hBannerHtml}
      ${tradeContextHtml}
      <div class="calc-section">
        <div class="calc-sec-title">
          <span>خطة <span class="ltr">${esc(tfTitle)}</span> والأهداف (${esc(verdictLabel)})</span>
          ${exitTxt ? `<small class="ltr">توزيع T1/T2: ${esc(exitTxt)}</small>` : ""}
        </div>
        ${planBodyHtml}
      </div>
    `;

    const sparkAndChecksHtml = isSnapshotFallback
      ? ""
      : `
      <div class="drawer-spark-wrap">
        <div class="calc-sec-title" style="margin-bottom:6px">
          <span>حركة آخر 48 شمعة</span>
          <span class="ltr num ${isFiniteNum(sparkPct) ? (sparkPct >= 0 ? "delta-up" : "delta-down") : ""}">${sparkPct !== null ? esc(fmtPct(sparkPct, 2)) : "—"}</span>
        </div>
        ${bigSpark}
      </div>

      ${
        warnings.length
          ? `<div class="calc-banner-warn">
              <span>⚠️</span>
              <span>${warnings.join(" · ")}</span>
            </div>`
          : ""
      }

      <div class="calc-section">
        <div class="calc-sec-title">
          <span>قائمة التحقق (${toNum(c.score)}/7) · ${esc(trackLabel)}</span>
          <small>حد المدمج: ${minRr.toFixed(2)}R</small>
        </div>
        <div class="checks-grid">
          ${Object.entries(SCORE_CHECK_LABELS)
            .map(([key, label]) => {
              const ok = Boolean(checks[key]);
              return `<div class="check-item ${ok ? "is-ok" : "is-fail"}">
                <span class="check-dot">${ok ? "✓" : "✕"}</span>
                <span>${esc(label)}</span>
              </div>`;
            })
            .join("")}
        </div>
      </div>
    `;

    const metricsSectionHtml = isSnapshotFallback
      ? `
      <div class="calc-section">
        <div class="calc-sec-title"><span>بيانات الإشارة المحفوظة</span></div>
        <div class="kv-list">
          <div class="kv-row"><span class="kv-k">الإطار الأكبر (<span class="ltr">${esc(htf)}</span>)</span><span class="kv-v">${esc(mtf.cloud_pos === "BELOW" ? `عكس ${htf}` : `مع ${htf}`)}</span></div>
          <div class="kv-row"><span class="kv-k"><span class="ltr">R:R (T1 / مدمج)</span></span><span class="kv-v ltr">${isFiniteNum(plan.rr_t1_net) ? plan.rr_t1_net.toFixed(2) : "—"} / ${isFiniteNum(plan.rr_blended_net) ? plan.rr_blended_net.toFixed(2) : "—"}</span></div>
          ${c._snapshotGate ? `<div class="kv-row"><span class="kv-k">بوابة السوق وقت الإشارة</span><span class="kv-v">${esc(GATE_MAP[c._snapshotGate]?.label || c._snapshotGate)}</span></div>` : ""}
          ${c._snapshotEntryMode ? `<div class="kv-row"><span class="kv-k">وضع التنفيذ</span><span class="kv-v ltr">${esc(c._snapshotEntryMode)}</span></div>` : ""}
        </div>
      </div>
    `
      : `
      <div class="calc-section">
        <div class="calc-sec-title"><span>المؤشرات والقوة النسبية</span></div>
        <div class="kv-list">
          <div class="kv-row"><span class="kv-k">الإطار الأكبر (<span class="ltr">${esc(htf)}</span>)</span><span class="kv-v">${esc((CLOUD_POS_MAP[mtf.cloud_pos] || CLOUD_POS_MAP.UNKNOWN).label)} ${isFiniteNum(mtf.rsi) ? `<span class="ltr num">(RSI ${mtf.rsi.toFixed(1)})</span>` : ""}</span></div>
          ${ltf.available ? `<div class="kv-row"><span class="kv-k">تأكيد <span class="ltr">1H</span></span><span class="kv-v">${ltf.ok ? "مناسب ✓" : esc(ltf.note_ar || "حذر")} ${isFiniteNum(ltf.rsi) ? `<span class="ltr num">(RSI ${ltf.rsi.toFixed(1)}${ltf.choch_bullish ? " · CHoCH" : ""})</span>` : ""}</span></div>` : ""}
          <div class="kv-row"><span class="kv-k">RSI / RVOL</span><span class="kv-v ltr">${isFiniteNum(c.rsi) ? c.rsi.toFixed(1) : "—"} / ${isFiniteNum(c.rvol) ? c.rvol.toFixed(2) : "—"}</span></div>
          <div class="kv-row"><span class="kv-k">حالة الزخم (Squeeze)</span><span class="kv-v">${esc(MOM_STATE_MAP[c.squeeze?.mom_state] || "—")}${c.squeeze?.in_squeeze ? " · مضغوط" : ""}</span></div>
          <div class="kv-row"><span class="kv-k">القوة مقابل BTC (7ي / 24س)</span><span class="kv-v ltr">${esc(fmtPct(c.rs?.rs_7d_pct, 2))} / ${esc(fmtPct(c.rs?.rs_24h_pct, 2))}</span></div>
          <div class="kv-row"><span class="kv-k">القوة مقابل ETH (7ي)</span><span class="kv-v ltr">${esc(fmtPct(c.rs?.rs_eth_7d_pct, 2))}</span></div>
          <div class="kv-row"><span class="kv-k"><span class="ltr">R:R (T1 / T2)</span> · مدمج</span><span class="kv-v ltr">${isFiniteNum(plan.rr_t1_net) ? plan.rr_t1_net.toFixed(2) : "—"} / ${isFiniteNum(plan.rr_net) ? plan.rr_net.toFixed(2) : "—"} / ${isFiniteNum(plan.rr_blended_net) ? plan.rr_blended_net.toFixed(2) : "—"}</span></div>
          <div class="kv-row"><span class="kv-k">مصدر الأهداف</span><span class="kv-v">${esc(plan.targets_source === "LIQUIDITY" ? "مستويات سيولة" : plan.targets_source === "MIXED" ? "مختلط" : "ATR")}</span></div>
        </div>
      </div>
    `;

    const hasDepthSnapshot =
      depth.ok &&
      (isFiniteNum(depth.bid_ask_ratio) ||
        isFiniteNum(depth.spread_pct) ||
        isFiniteNum(displayBidUsd) ||
        isFiniteNum(depth.min_side_usdt_2pct));

    container.innerHTML = `
      ${planSectionHtml}
      ${sparkAndChecksHtml}
      ${metricsSectionHtml}

      ${
        hasDepthSnapshot
          ? `<div class="calc-section">
              <div class="calc-sec-title"><span>عمق دفتر الطلبات (${esc(covLbl)})</span></div>
              <div class="kv-list">
                <div class="kv-row"><span class="kv-k">نسبة الشراء / البيع</span><span class="kv-v ltr">${isFiniteNum(depth.bid_ask_ratio) ? `${depth.bid_ask_ratio.toFixed(2)}x` : "—"}</span></div>
                <div class="kv-row"><span class="kv-k">السبريد</span><span class="kv-v ltr">${isFiniteNum(depth.spread_pct) ? `${depth.spread_pct.toFixed(3)}%` : "—"}</span></div>
                ${
                  isFiniteNum(displayBidUsd) || isFiniteNum(displayAskUsd)
                    ? `<div class="kv-row"><span class="kv-k">سيولة الشراء / البيع (${esc(covLbl)})</span><span class="kv-v ltr">${esc(fmtUsdCompact(displayBidUsd))} / ${esc(fmtUsdCompact(displayAskUsd))}</span></div>`
                    : isFiniteNum(depth.min_side_usdt_2pct)
                    ? `<div class="kv-row"><span class="kv-k">أقل طرف عمق (±2%)</span><span class="kv-v ltr">${esc(fmtUsdCompact(depth.min_side_usdt_2pct))}</span></div>`
                    : ""
                }
                ${depth.bid_wall?.price ? `<div class="kv-row"><span class="kv-k">أكبر جدار شراء (مجمع 0.25%)</span><span class="kv-v ltr">${esc(fmtPrice(depth.bid_wall.price))} (${esc(fmtUsdCompact(depth.bid_wall.usdt))})</span></div>` : ""}
                ${depth.ask_wall?.price ? `<div class="kv-row"><span class="kv-k">أكبر جدار بيع (مجمع 0.25%)</span><span class="kv-v ltr">${esc(fmtPrice(depth.ask_wall.price))} (${esc(fmtUsdCompact(depth.ask_wall.usdt))})</span></div>` : ""}
              </div>
            </div>`
          : ""
      }

      <a id="binanceOpenLink" class="binance-link" href="${esc(binanceUrl)}" target="_blank" rel="noopener noreferrer">
        <span>فتح <span class="ltr">${esc(c.symbol)}</span> على Binance Spot</span>
        <span aria-hidden="true">↗</span>
      </a>
    `;

    const link = container.querySelector("#binanceOpenLink");
    if (link) {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        openExternalLink(binanceUrl);
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Forward Tracker Live Performance Card (Read-Only, Isolated)
  // ---------------------------------------------------------------------------

  const FT_HTF_LABELS = {
    WITH_1D: "مع 1D",
    COUNTER_1D: "عكس 1D",
  };

  const FT_DEPTH_LABELS = {
    COMPLETE_2PCT: "مكتملة (±2%)",
    INCOMPLETE_2PCT: "ناقصة (<±2%)",
  };

  function fmtFtInt(val) {
    return isFiniteNum(val) ? String(Math.trunc(val)) : "0";
  }

  function fmtFtPct(val) {
    if (!isFiniteNum(val)) return "—";
    return `${val.toFixed(1)}%`;
  }

  function fmtFtR(val, decimals = 2) {
    if (!isFiniteNum(val)) return "—";
    const sign = val > 0 ? "+" : "";
    return `${sign}${val.toFixed(decimals)}R`;
  }

  function fmtFtPf(stats) {
    if (stats?.profit_factor_infinite === true) return "∞";
    if (isFiniteNum(stats?.profit_factor)) return stats.profit_factor.toFixed(2);
    return "—";
  }

  function fmtFtDd(stats) {
    if (!isFiniteNum(stats?.max_dd_r)) return "—";
    const ddR = `${stats.max_dd_r.toFixed(2)}R`;
    if (isFiniteNum(stats?.max_dd_pct)) {
      return `${ddR} (${stats.max_dd_pct.toFixed(1)}%)`;
    }
    return ddR;
  }

  function fmtFtHours(val) {
    if (!isFiniteNum(val)) return "—";
    return `${val.toFixed(1)} س`;
  }

  function ftSignClass(val) {
    if (!isFiniteNum(val) || val === 0) return "";
    return val > 0 ? "is-pos" : "is-neg";
  }

  function buildFtSampleBadge(stats, cfg) {
    const isWarn = stats?.small_sample_warning !== false;
    const rawNote = typeof stats?.sample_note_ar === "string" ? stats.sample_note_ar.trim() : "";
    let noteText = rawNote;
    if (!noteText) {
      const closed = isFiniteNum(stats?.closed) ? Math.trunc(stats.closed) : 0;
      const minSample = isFiniteNum(cfg?.min_reliable_sample) ? Math.trunc(cfg.min_reliable_sample) : null;
      if (isWarn) {
        noteText =
          minSample !== null
            ? `عينة غير كافية للحكم النهائي (${closed}/${minSample} صفقة مغلقة)`
            : `عينة غير كافية للحكم النهائي (${closed} صفقة مغلقة)`;
      } else {
        noteText = `عينة كافية مبدئياً (${closed} صفقة مغلقة)`;
      }
    }
    return `
      <div class="ft-sample-badge ${isWarn ? "is-warn" : "is-ok"}">
        <span aria-hidden="true">${isWarn ? "⚠️" : "✓"}</span>
        <span>${esc(noteText)}</span>
      </div>
    `;
  }

  function buildFtCountersHtml(stats) {
    return `
      <div class="ft-counters">
        <span class="ft-counter-chip">مغلقة <strong>${esc(fmtFtInt(stats?.closed))}</strong></span>
        <span class="ft-counter-chip">مفتوحة <strong>${esc(fmtFtInt(stats?.open))}</strong></span>
        <span class="ft-counter-chip">معلّقة <strong>${esc(fmtFtInt(stats?.pending))}</strong></span>
        <span class="ft-counter-chip">غير منفّذة <strong>${esc(fmtFtInt(stats?.unfilled))}</strong></span>
        <span class="ft-counter-chip">الإجمالي <strong>${esc(fmtFtInt(stats?.total_signals))}</strong></span>
      </div>
    `;
  }

  function buildFtMetricsHtml(stats, emptyText) {
    const closedCount = isFiniteNum(stats?.closed) ? Math.trunc(stats.closed) : 0;
    const emptyBanner =
      closedCount === 0
        ? `<div class="ft-empty-note">${esc(emptyText)}</div>`
        : "";

    const wrText = fmtFtPct(stats?.win_rate_pct);
    const expText = fmtFtR(stats?.expectancy_r, 2);
    const expCls = ftSignClass(stats?.expectancy_r);
    const pfText = fmtFtPf(stats);
    const ddText = fmtFtDd(stats);
    const totalRText = fmtFtR(stats?.total_r, 2);
    const totalRCls = ftSignClass(stats?.total_r);
    const conflictsText = isFiniteNum(stats?.conflicts) ? String(Math.trunc(stats.conflicts)) : "—";
    const avgDurText = fmtFtHours(stats?.avg_duration_hours);

    return `
      ${emptyBanner}
      <div class="ft-kpi-grid">
        <div class="ft-kpi-box">
          <span class="ft-kpi-label"><span class="ltr">Win Rate</span></span>
          <span class="ft-kpi-val ltr">${esc(wrText)}</span>
        </div>
        <div class="ft-kpi-box">
          <span class="ft-kpi-label"><span class="ltr">Expectancy</span></span>
          <span class="ft-kpi-val ltr ${expCls}">${esc(expText)}</span>
        </div>
        <div class="ft-kpi-box">
          <span class="ft-kpi-label"><span class="ltr">Profit Factor</span></span>
          <span class="ft-kpi-val ltr">${esc(pfText)}</span>
        </div>
        <div class="ft-kpi-box">
          <span class="ft-kpi-label"><span class="ltr">Max DD</span></span>
          <span class="ft-kpi-val ltr">${esc(ddText)}</span>
        </div>
      </div>
      <div class="ft-sub-strip">
        <div class="ft-sub-cell">
          <span class="ft-sub-label">إجمالي <span class="ltr">R</span></span>
          <span class="ft-sub-val ltr ${totalRCls}">${esc(totalRText)}</span>
        </div>
        <div class="ft-sub-cell">
          <span class="ft-sub-label">التعارضات</span>
          <span class="ft-sub-val ltr">${esc(conflictsText)}</span>
        </div>
        <div class="ft-sub-cell">
          <span class="ft-sub-label">متوسط المدة</span>
          <span class="ft-sub-val ltr">${esc(avgDurText)}</span>
        </div>
      </div>
    `;
  }

  function buildFtBreakdownGroup(title, groupObj, labelResolver) {
    if (!groupObj || typeof groupObj !== "object") return "";
    const entries = Object.entries(groupObj);
    if (!entries.length) return "";

    const rowsHtml = entries
      .map(([key, row]) => {
        const label = labelResolver(key);
        const closed = isFiniteNum(row?.closed) ? Math.trunc(row.closed) : 0;
        const total = isFiniteNum(row?.total_signals) ? Math.trunc(row.total_signals) : 0;
        const warnMark = row?.small_sample_warning === true ? '<span title="عينة صغيرة" aria-label="عينة صغيرة">⚠️</span>' : "";
        const wr = fmtFtPct(row?.win_rate_pct);
        const exp = fmtFtR(row?.expectancy_r, 2);
        const expCls = ftSignClass(row?.expectancy_r);
        const pf = fmtFtPf(row);

        return `
          <div class="ft-bd-row">
            <span class="ft-bd-name">${warnMark}<span>${esc(label)}</span></span>
            <span class="ft-bd-metrics ltr">
              <span>N ${esc(closed)}/${esc(total)}</span>
              <span>WR ${esc(wr)}</span>
              <span class="${expCls}">${esc(exp)}</span>
              <span>PF ${esc(pf)}</span>
            </span>
          </div>
        `;
      })
      .join("");

    return `
      <div class="ft-bd-group">
        <div class="ft-bd-title">${esc(title)}</div>
        ${rowsHtml}
      </div>
    `;
  }

  function buildFtLiveBreakdownsHtml(breakdowns, liveStats) {
    const hasActivity =
      (isFiniteNum(liveStats?.total_signals) && liveStats.total_signals > 0) ||
      (isFiniteNum(liveStats?.closed) && liveStats.closed > 0);
    const openAttr = state.ftOpenDetails.has("live-breakdowns") ? " open" : "";

    if (!breakdowns || typeof breakdowns !== "object" || !hasActivity) {
      return `
        <details class="ft-details" data-ft-details="live-breakdowns"${openAttr}>
          <summary>
            <span>تفاصيل الأداء</span>
            <span class="ft-details-chevron" aria-hidden="true">▾</span>
          </summary>
          <div class="ft-details-body">
            <div class="ft-empty-note" style="margin-top: 8px;">لا توجد بيانات تفصيلية بعد — ستظهر التقسيمات تلقائياً عند تسجيل أولى فرص BUY_STAGED.</div>
          </div>
        </details>
      `;
    }

    const groupsHtml = [
      buildFtBreakdownGroup("حسب النموذج", breakdowns.by_setup, (k) => SETUP_MAP[k] || k),
      buildFtBreakdownGroup("حسب البوابة", breakdowns.by_gate, (k) => GATE_MAP[k]?.label || k),
      buildFtBreakdownGroup("توافق اليومي (1D)", breakdowns.by_htf, (k) => FT_HTF_LABELS[k] || k),
      buildFtBreakdownGroup("تغطية الدفتر ±2%", breakdowns.by_depth_coverage, (k) => FT_DEPTH_LABELS[k] || k),
    ]
      .filter(Boolean)
      .join("");

    return `
      <details class="ft-details" data-ft-details="live-breakdowns"${openAttr}>
        <summary>
          <span>تفاصيل الأداء (النموذج · البوابة · 1D · ±2%)</span>
          <span class="ft-details-chevron" aria-hidden="true">▾</span>
        </summary>
        <div class="ft-details-body">
          ${groupsHtml || '<div class="ft-empty-note" style="margin-top: 8px;">لا توجد تقسيمات متاحة حالياً.</div>'}
        </div>
      </details>
    `;
  }

  function buildFtShadowSectionHtml(shadowStats, cfg, detailsKey = "shadow-170-199") {
    if (!shadowStats || typeof shadowStats !== "object") return "";
    const closedCount = isFiniteNum(shadowStats.closed) ? Math.trunc(shadowStats.closed) : 0;
    const totalCount = isFiniteNum(shadowStats.total_signals) ? Math.trunc(shadowStats.total_signals) : 0;
    const openAttr = state.ftOpenDetails.has(detailsKey) ? " open" : "";
    return `
      <details class="ft-details ft-shadow-details" data-ft-details="${esc(detailsKey)}"${openAttr}>
        <summary>
          <span class="ft-shadow-title-wrap">
            <span class="ft-shadow-main-title">مراقبة صامتة — ليست توصية دخول</span>
            <span class="ft-shadow-sub">مدمج <span class="ltr num">1.70–1.99</span></span>
          </span>
          <span class="ft-shadow-meta">
            <span class="ft-shadow-pill ltr">${esc(closedCount)}/${esc(totalCount)}</span>
            <span class="ft-details-chevron" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="ft-details-body" style="padding-top: 8px;">
          ${buildFtSampleBadge(shadowStats, cfg)}
          ${buildFtCountersHtml(shadowStats)}
          ${buildFtMetricsHtml(
            shadowStats,
            "لم تُغلق صفقات في مسار المراقبة الصامتة بعد — هذا المسار للقياس البحثي فقط ولا يُفعّل توصية دخول."
          )}
        </div>
      </details>
    `;
  }

  function buildFtFooterMetaHtml(cfg) {
    if (!cfg || typeof cfg !== "object") return "";
    const parts = [];
    if (isFiniteNum(cfg.fee_round_trip_pct)) {
      parts.push(
        `<span class="ft-footer-item">عمولة/انزلاق محسوب: <span class="ltr num">${esc(cfg.fee_round_trip_pct.toFixed(2))}%</span></span>`
      );
    }
    if (isFiniteNum(cfg.entry_expiry_bars)) {
      parts.push(
        `<span class="ft-footer-item">صلاحية الدخول: <span class="ltr num">${esc(Math.trunc(cfg.entry_expiry_bars))}</span> شموع</span>`
      );
    }
    if (isFiniteNum(cfg.max_hold_bars)) {
      parts.push(
        `<span class="ft-footer-item">السقف الزمني: <span class="ltr num">${esc(Math.trunc(cfg.max_hold_bars))}</span> شمعة</span>`
      );
    }
    if (!parts.length) return "";
    return `<div class="ft-footer-meta">${parts.join("")}</div>`;
  }

  function buildForwardTrackerHtml(trackerState) {
    if (!trackerState || trackerState.status === "idle" || trackerState.status === "loading") {
      return `
        <div class="ft-header">
          <div class="ft-title-group">
            <h2 class="ft-title">الأداء الحي <span class="ltr">(Forward Tracker)</span></h2>
            <span class="ft-subtitle">الأداء الفعلي للرادار</span>
          </div>
        </div>
        <div class="ft-empty-note">جارٍ تحميل سجل الأداء الحي…</div>
      `;
    }

    if (trackerState.status === "error" || !trackerState.data) {
      return `
        <div class="ft-header">
          <div class="ft-title-group">
            <h2 class="ft-title">الأداء الحي <span class="ltr">(Forward Tracker)</span></h2>
            <span class="ft-subtitle">الأداء الفعلي للرادار</span>
          </div>
        </div>
        <div class="ft-empty-note">لا تتوفر بيانات سجل الأداء الحي بعد</div>
      `;
    }

    const data = trackerState.data;
    const cfg = data.config || {};
    const byTrack = data.by_track || {};
    const live = byTrack.LIVE_BUY_STAGED || {};
    const shadow = byTrack.SHADOW_RR_170_199 || null;
    const updatedHm = formatEetHm(data.updated_at_utc);
    const tfLabel = typeof cfg.timeframe === "string" && cfg.timeframe.trim() ? cfg.timeframe.trim() : "4H";

    return `
      <div class="ft-header">
        <div class="ft-title-group">
          <h2 class="ft-title">الأداء الفعلي للرادار</h2>
          <span class="ft-subtitle"><span class="ltr">Forward Tracker · ${esc(tfLabel)} · LIVE_BUY_STAGED</span></span>
        </div>
        ${
          updatedHm
            ? `<span class="ft-updated">تحديث <span class="ltr num">${esc(updatedHm)}</span></span>`
            : ""
        }
      </div>
      ${buildFtSampleBadge(live, cfg)}
      ${buildFtCountersHtml(live)}
      ${buildFtMetricsHtml(
        live,
        "لم تُغلق صفقات بعد — ستظهر الإحصائيات تلقائياً بعد أول فرص BUY_STAGED"
      )}
      ${buildFtLiveBreakdownsHtml(data.live_breakdowns, live)}
      ${buildFtShadowSectionHtml(shadow, cfg, "shadow-170-199")}
      ${buildFtNearMissShadowSectionHtml(state.nearMiss)}
      ${buildFtFooterMetaHtml(cfg)}
    `;
  }

  function renderForwardTracker() {
    const el = document.getElementById("forwardTrackerCard");
    if (!el) return;

    // Preserve any currently open <details> accordions before replacing innerHTML
    const existingDetails = el.querySelectorAll?.("details[data-ft-details]") || [];
    existingDetails.forEach((d) => {
      const key = d.dataset?.ftDetails || d.getAttribute?.("data-ft-details");
      if (!key) return;
      const isOpen = Boolean(d.open || (typeof d.hasAttribute === "function" && d.hasAttribute("open")));
      if (isOpen) state.ftOpenDetails.add(key);
      else state.ftOpenDetails.delete(key);
    });

    el.innerHTML = buildForwardTrackerHtml(state.forwardTracker);

    const renderedDetails = el.querySelectorAll?.("details[data-ft-details]") || [];
    renderedDetails.forEach((d) => {
      const key = d.dataset?.ftDetails || d.getAttribute?.("data-ft-details");
      if (!key) return;
      if (state.ftOpenDetails.has(key)) {
        d.open = true;
        if (typeof d.setAttribute === "function") d.setAttribute("open", "");
      }
      if (typeof d.addEventListener === "function") {
        d.addEventListener("toggle", () => {
          if (d.open) state.ftOpenDetails.add(key);
          else state.ftOpenDetails.delete(key);
        });
      }
    });
  }

  async function loadForwardTracker() {
    if (state.forwardTracker.status === "idle") {
      state.forwardTracker = { status: "loading", data: null, error: null };
      renderForwardTracker();
    }
    try {
      const url = `${FORWARD_TRACKER_URL}?_=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      if (!data || typeof data !== "object" || !data.by_track || typeof data.by_track !== "object") {
        throw new Error("invalid forward tracker summary schema");
      }
      state.forwardTracker = { status: "ok", data, error: null };
    } catch (err) {
      state.forwardTracker = {
        status: "error",
        data: null,
        error: err?.message || String(err),
      };
    }
    renderForwardTracker();
  }

  // ---------------------------------------------------------------------------
  // Isolated Clean 6/7 Near-Miss Manual Watchlist & Shadow Accordion
  // ---------------------------------------------------------------------------

  const NEAR_MISS_CHECK_LABELS = {
    close_confirm: "تأكيد الإغلاق",
    depth_borderline: "عمق دفتر الأوامر (حدّي)",
    rvol_borderline: "حجم التداول RVOL",
    rr_blended_borderline: "مدمج R:R (حدّي)",
    rr_t1_borderline: "هدف T1 (حدّي)",
    cloud_dist_borderline: "مسافة السحابة",
    rs_btc_borderline: "القوة النسبية مقابل BTC",
    setup_tier_watch: "نموذج مراقبة (غير أساسي)",
    htf_ceiling_or_counter_1d: "توافق فريم 1D",
  };

  function buildNearMissWatchlistHtml(nmState) {
    const data = nmState && nmState.status === "ok" && nmState.data && typeof nmState.data === "object"
      ? nmState.data
      : null;
    const rawList = data && Array.isArray(data.current_watchlist) ? data.current_watchlist : [];
    const items = rawList.filter((item) => item && typeof item === "object" && item.symbol).slice(0, 3);

    if (!items.length) {
      return '<div class="nm-quiet-empty">لا توجد فرص <span class="ltr num">6/7</span> نظيفة حالياً</div>';
    }

    const rowsHtml = items
      .map((item) => {
        const sym = String(item.symbol || "").toUpperCase();
        const setupRaw = String(item.setup_type || "");
        const setupAr = SETUP_MAP[setupRaw] || setupRaw || "مراقبة";
        const priceTxt = isFiniteNum(item.price) ? fmtPrice(item.price) : "—";
        const rrTxt = isFiniteNum(item.rr_blended) ? Number(item.rr_blended).toFixed(2) : "—";
        const missingReason =
          (typeof item.missing_reason_ar === "string" && item.missing_reason_ar.trim()) ||
          NEAR_MISS_CHECK_LABELS[item.missing_check] ||
          String(item.missing_check || "شرط واحد غير مكتمل");
        return `
          <div class="nm-row">
            <div class="nm-row-top">
              <div class="nm-row-id">
                <span class="nm-sym ltr">${esc(sym)}</span>
                <span class="nm-setup">${esc(setupAr)}</span>
              </div>
              <div class="nm-row-metrics">
                <span class="nm-price ltr">${esc(priceTxt)}</span>
                <span class="nm-rr">مدمج <strong class="ltr">${esc(rrTxt)}</strong></span>
              </div>
            </div>
            <div class="nm-missing-tag">الناقص: ${esc(missingReason)}</div>
          </div>
        `;
      })
      .join("");

    return `
      <div class="nm-card">
        <div class="nm-header">
          <h3 class="nm-title">على الباب (<span class="ltr num">6/7</span> نظيفة — مراقبة يدوية فقط)</h3>
          <span class="nm-disclaimer">مراقبة يدوية فقط — غير معتمد للدخول</span>
        </div>
        <div class="nm-rows">${rowsHtml}</div>
      </div>
    `;
  }

  function renderNearMissWatchlist() {
    const el = document.getElementById("nearMissWatchlist");
    if (!el) return;
    el.innerHTML = buildNearMissWatchlistHtml(state.nearMiss);
  }

  function buildFtNearMissShadowSectionHtml(nmState) {
    const data = nmState && nmState.status === "ok" && nmState.data && typeof nmState.data === "object"
      ? nmState.data
      : null;
    const overall = data && data.overall && typeof data.overall === "object" ? data.overall : {};
    const closedCount = isFiniteNum(overall.closed_count) ? Math.trunc(overall.closed_count) : 0;
    const totalCount = isFiniteNum(overall.total_logged) ? Math.trunc(overall.total_logged) : 0;
    const summaryMap =
      data && data.summary_by_missing_check && typeof data.summary_by_missing_check === "object"
        ? data.summary_by_missing_check
        : {};
    const keys = Object.keys(summaryMap);

    let bodyHtml = "";
    if (!keys.length) {
      bodyHtml =
        '<div class="ft-empty-note" style="margin-top: 6px;">لم تُسجَّل فرص <span class="ltr num">6/7</span> نظيفة في السجل الصامت بعد — يبدأ التجميع تلقائياً مع الدورات القادمة لتحليل صرامة الفلاتر.</div>';
    } else {
      const rowsHtml = keys
        .map((key) => {
          const row = summaryMap[key] || {};
          const label =
            (typeof row.label_ar === "string" && row.label_ar.trim()) ||
            NEAR_MISS_CHECK_LABELS[key] ||
            key;
          const openCnt = isFiniteNum(row.open_count) ? Math.trunc(row.open_count) : 0;
          const pendCnt = isFiniteNum(row.pending_count) ? Math.trunc(row.pending_count) : 0;
          const activeTotal = openCnt + pendCnt;
          const activeTag =
            activeTotal > 0 ? `<span class="nm-active-mini">(${esc(activeTotal)} نشطة)</span>` : "";
          const nClosed = isFiniteNum(row.total_closed) ? Math.trunc(row.total_closed) : 0;
          const wrTxt = isFiniteNum(row.win_rate) ? `${Number(row.win_rate).toFixed(0)}%` : "—";
          let avgRTxt = "—";
          let avgRCls = "";
          if (isFiniteNum(row.avg_r)) {
            const val = Number(row.avg_r);
            avgRTxt = `${val >= 0 ? "+" : ""}${val.toFixed(2)}R`;
            if (val > 0) avgRCls = " is-pos";
            else if (val < 0) avgRCls = " is-neg";
          }
          return `
            <tr>
              <td>${esc(label)}${activeTag}</td>
              <td class="num-cell">${esc(nClosed)}</td>
              <td class="num-cell">${esc(wrTxt)}</td>
              <td class="num-cell${avgRCls}">${esc(avgRTxt)}</td>
            </tr>
          `;
        })
        .join("");

      bodyHtml = `
        <div class="nm-table-wrap">
          <table class="nm-table" aria-label="سجل 6/7 الصامت حسب الشرط الناقص">
            <thead>
              <tr>
                <th>الشرط الناقص</th>
                <th class="ltr">المغلقة</th>
                <th class="ltr">النجاح%</th>
                <th class="ltr">متوسط R</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
    }

    const openAttr = state.ftOpenDetails.has("shadow-near-miss") ? " open" : "";
    return `
      <details class="ft-details ft-shadow-details ft-nm-details" data-ft-details="shadow-near-miss"${openAttr}>
        <summary>
          <span class="ft-shadow-title-wrap">
            <span class="ft-shadow-main-title">سجل <span class="ltr num">6/7</span> الصامت (تحليل الفلاتر)</span>
            <span class="ft-shadow-sub">معزول تماماً عن <span class="ltr">LIVE_BUY_STAGED</span> و <span class="ltr">1.70–1.99</span></span>
          </span>
          <span class="ft-shadow-meta">
            <span class="ft-shadow-pill ltr">${esc(closedCount)}/${esc(totalCount)}</span>
            <span class="ft-details-chevron" aria-hidden="true">▾</span>
          </span>
        </summary>
        <div class="ft-details-body" style="padding-top: 8px;">
          ${bodyHtml}
        </div>
      </details>
    `;
  }

  async function loadNearMissTracker() {
    try {
      const url = `${NEAR_MISS_TRACKER_URL}?_=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        state.nearMiss = { status: "empty", data: null, error: null };
      } else {
        const data = await res.json();
        if (data && typeof data === "object") {
          state.nearMiss = { status: "ok", data, error: null };
        } else {
          state.nearMiss = { status: "empty", data: null, error: null };
        }
      }
    } catch {
      state.nearMiss = { status: "empty", data: null, error: null };
    }
    renderNearMissWatchlist();
    renderForwardTracker();
  }

  // ---------------------------------------------------------------------------
  // Shared Trade Helpers & Latest 4H Radar LIVE Trades Card (Isolated LIVE Only)
  // ---------------------------------------------------------------------------

  const FT_TRADE_STATUS_LABELS = {
    OPEN: { label: "مفتوحة", cls: "is-open" },
    PENDING: { label: "معلّقة", cls: "is-pending" },
    CLOSED: { label: "مغلقة", cls: "" },
    UNFILLED: { label: "منتهية", cls: "" },
    EXPIRED: { label: "منتهية", cls: "" },
  };

  const FT_TRADE_EXIT_LABELS = {
    T1_AND_T2: "هدف T1 + T2",
    T2_HIT: "هدف T2",
    T1_THEN_BREAKEVEN: "T1 ثم تعادل",
    T1_THEN_BE: "T1 ثم تعادل",
    T1_THEN_BE_CONFLICT: "T1/تعادل (تعارض)",
    T1_THEN_TIMEOUT: "T1 ثم انتهاء مدة",
    STOP_LOSS: "وقف خسارة",
    STOP_LOSS_CONFLICT: "وقف خسارة (تعارض)",
    TIMEOUT: "انتهاء المدة",
    expired_unfilled: "انتهت دون تعبئة",
    ran_to_t1_before_fill: "سبق الدخول إلى T1",
  };

  function parseCsvBool(raw) {
    if (typeof raw === "boolean") return raw;
    const s = String(raw || "").trim().toLowerCase();
    return s === "true" || s === "1" || s === "yes";
  }

  function parseCsvNum(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  function parseSplitCsv(raw, fallback = [50, 50]) {
    if (Array.isArray(raw) && raw.length === 2) {
      const a = Number(raw[0]);
      const b = Number(raw[1]);
      if (Number.isFinite(a) && Number.isFinite(b)) return [a, b];
    }
    const text = String(raw || "").trim();
    if (text.includes("/")) {
      const parts = text.split("/");
      const a = Number(parts[0]);
      const b = Number(parts[1]);
      if (Number.isFinite(a) && Number.isFinite(b)) return [a, b];
    }
    return fallback;
  }

  function computeTradeStopPct(row) {
    const direct = parseCsvNum(row.stop_pct);
    if (direct !== null && direct > 0) return direct;
    const entryMid = parseCsvNum(row.entry_mid);
    const inv = parseCsvNum(row.invalidation);
    if (entryMid !== null && inv !== null && entryMid > 0 && entryMid > inv) {
      return ((entryMid - inv) / entryMid) * 100;
    }
    return null;
  }

  function orderTradesActiveFirst(rows) {
    const priority = (row) => {
      const st = String(row.status || "").trim().toUpperCase();
      if (st === "OPEN") return 0;
      if (st === "PENDING") return 1;
      return 2;
    };
    return rows
      .map((row, idx) => ({ row, idx }))
      .sort((a, b) => {
        const pa = priority(a.row);
        const pb = priority(b.row);
        if (pa !== pb) return pa - pb;
        const ta = String(a.row.candle_close_utc || "");
        const tb = String(b.row.candle_close_utc || "");
        if (ta !== tb) return tb.localeCompare(ta);
        return b.idx - a.idx;
      })
      .map((x) => x.row);
  }

  function getOrderedLive4hTrades(rows) {
    if (!Array.isArray(rows)) return [];
    const liveOnly = rows.filter(
      (r) => r && String(r.track || "").trim().toUpperCase() === "LIVE_BUY_STAGED"
    );
    return orderTradesActiveFirst(liveOnly);
  }

  function buildTradeTimeInfo(row, source) {
    const isLab1h = source === "1H";
    const barHours = isLab1h ? 1 : 4;
    const maxHoldBars = isLab1h ? 72 : 60;
    const entryExpiryBars = 6;
    const statusKey = String(row?.status || "").trim().toUpperCase();

    const signalIso = String(row?.candle_close_utc || "").trim();
    const fillIso = String(row?.fill_close_time_utc || row?.filled_at_utc || row?.entry_fill_utc || "").trim();
    const exitIso = String(row?.exit_close_time_utc || row?.closed_at_utc || row?.exit_time_utc || "").trim();

    const signalMs = parseIsoMsSafe(signalIso);
    const fillMs = parseIsoMsSafe(fillIso);
    const exitMs = parseIsoMsSafe(exitIso);
    const nowMs = Date.now();

    const durationBarsRaw = parseCsvNum(row?.duration_bars ?? row?.bars_held);
    const barsElapsedRaw = parseCsvNum(row?.bars_elapsed_since_signal);

    const signalShortEet = formatEetDateTime(signalIso, { includeTz: false });
    const fillShortEet = formatEetDateTime(fillIso, { includeTz: false });
    const signalFullEet = formatEetDateTime(signalIso, { includeTz: true });
    const fillFullEet = formatEetDateTime(fillIso, { includeTz: true });
    const exitFullEet = formatEetDateTime(exitIso, { includeTz: true });

    const isOpen = statusKey === "OPEN";
    const isPending = statusKey === "PENDING";
    const isEnded = statusKey === "CLOSED" || statusKey === "UNFILLED" || statusKey === "EXPIRED";

    // Row primary compact date/time (fill time for OPEN/filled trades, signal time otherwise)
    const rowDateTime = isPending
      ? signalShortEet
      : (fillShortEet || signalShortEet);

    let durationMs = null;
    let rowDurationLabel = "";
    let durationPlain = "";

    if (isOpen) {
      const startMs = fillMs ?? signalMs;
      if (startMs !== null) {
        durationMs = Math.max(0, nowMs - startMs);
      } else if (durationBarsRaw !== null && durationBarsRaw > 0) {
        durationMs = durationBarsRaw * barHours * 3600000;
      }
      if (durationMs !== null) {
        rowDurationLabel = formatDurationAr(durationMs, { prefix: "منذ " });
        durationPlain = formatDurationAr(durationMs);
      }
    } else if (isPending) {
      if (signalMs !== null) {
        durationMs = Math.max(0, nowMs - signalMs);
      } else if (barsElapsedRaw !== null && barsElapsedRaw > 0) {
        durationMs = barsElapsedRaw * barHours * 3600000;
      }
      if (durationMs !== null) {
        rowDurationLabel = formatDurationAr(durationMs, { prefix: "منذ " });
        durationPlain = formatDurationAr(durationMs);
      }
    } else if (isEnded) {
      const startMs = fillMs ?? signalMs;
      if (exitMs !== null && startMs !== null) {
        durationMs = Math.max(0, exitMs - startMs);
      } else if (durationBarsRaw !== null && durationBarsRaw > 0) {
        durationMs = durationBarsRaw * barHours * 3600000;
      } else if (barsElapsedRaw !== null && barsElapsedRaw > 0) {
        durationMs = barsElapsedRaw * barHours * 3600000;
      }
      if (durationMs !== null) {
        rowDurationLabel = formatDurationAr(durationMs, { prefix: "المدة " });
        durationPlain = formatDurationAr(durationMs);
      }
    }

    // Candle progress against time cap (X/60 for 4H, X/72 for 1H; X/6 expiry wait for PENDING)
    let candleProgressText = "";
    if (isOpen || statusKey === "CLOSED") {
      let barsHeld = durationBarsRaw !== null && durationBarsRaw > 0 ? Math.trunc(durationBarsRaw) : null;
      if (barsHeld === null && durationMs !== null) {
        barsHeld = Math.max(1, Math.floor(durationMs / (barHours * 3600000)));
      }
      if (barsHeld !== null) {
        candleProgressText = `${barsHeld}/${maxHoldBars} شمعة`;
      }
    } else if (isPending) {
      const waitBars =
        barsElapsedRaw !== null && barsElapsedRaw >= 0
          ? Math.trunc(barsElapsedRaw)
          : durationMs !== null
          ? Math.floor(durationMs / (barHours * 3600000))
          : null;
      if (waitBars !== null) {
        candleProgressText = `${waitBars}/${entryExpiryBars} شمعة انتظار`;
      }
    }

    return {
      signalShortEet,
      fillShortEet,
      signalFullEet,
      fillFullEet,
      exitFullEet,
      rowDateTime,
      rowDurationLabel,
      durationPlain,
      candleProgressText,
      hasDistinctFillTime: Boolean(signalFullEet && fillFullEet && signalFullEet !== fillFullEet),
    };
  }

  function buildDrawerTradeContextHtml(tradeContext, source) {
    if (!tradeContext || !tradeContext.row) return "";
    const row = tradeContext.row;
    const isSnapshot = Boolean(tradeContext.isSnapshotFallback);
    const statusKey = String(row.status || "").trim().toUpperCase();
    const statusInfo = FT_TRADE_STATUS_LABELS[statusKey] || { label: statusKey || "—", cls: "" };
    const isClosed = statusKey === "CLOSED";
    const isActive = statusKey === "OPEN" || statusKey === "PENDING";
    const rNum = parseCsvNum(row.r_multiple);
    const statusPillCls = isClosed
      ? rNum !== null && rNum > 0
        ? "is-closed-pos"
        : rNum !== null && rNum < 0
        ? "is-closed-neg"
        : ""
      : statusInfo.cls;

    const avgEntry = parseCsvNum(row.avg_entry);
    const filledWeight = parseCsvNum(row.filled_weight);
    const entryLow = parseCsvNum(row.entry_low);
    const entryHigh = parseCsvNum(row.entry_high);
    const exitReason = String(row.exit_reason || "").trim();
    const exitLabel = exitReason ? FT_TRADE_EXIT_LABELS[exitReason] || exitReason : "";
    const timeInfo = buildTradeTimeInfo(row, source);

    const detailParts = [];
    if (avgEntry !== null && avgEntry > 0) {
      const fillPct = filledWeight !== null && filledWeight > 0 ? Math.round(filledWeight * 100) : null;
      detailParts.push(
        `دخول <strong class="ltr num">${esc(fmtPrice(avgEntry))}</strong>${fillPct !== null ? ` · تعبئة <strong class="ltr num">${esc(fillPct)}%</strong>` : ""}`
      );
    } else if (entryLow !== null && entryHigh !== null) {
      detailParts.push(
        `نطاق <strong class="ltr num">${esc(fmtPrice(entryLow))}–${esc(fmtPrice(entryHigh))}</strong>`
      );
    }

    if (timeInfo.hasDistinctFillTime) {
      detailParts.push(`الإشارة <span class="ltr num">${esc(timeInfo.signalFullEet)}</span>`);
      detailParts.push(`التعبئة <span class="ltr num">${esc(timeInfo.fillFullEet)}</span>`);
    } else if (timeInfo.fillFullEet) {
      detailParts.push(`الدخول <span class="ltr num">${esc(timeInfo.fillFullEet)}</span>`);
    } else if (timeInfo.signalFullEet) {
      detailParts.push(`الإشارة <span class="ltr num">${esc(timeInfo.signalFullEet)}</span>`);
    }

    if (timeInfo.exitFullEet && !isActive) {
      detailParts.push(`الإغلاق <span class="ltr num">${esc(timeInfo.exitFullEet)}</span>`);
    }

    if (timeInfo.durationPlain || timeInfo.candleProgressText) {
      const durLabelPrefix = statusKey === "PENDING" ? "الانتظار" : "المدة";
      const durCore = timeInfo.durationPlain
        ? `<strong class="num">${esc(timeInfo.durationPlain)}</strong>`
        : "";
      const capPart = timeInfo.candleProgressText
        ? `<span class="num">(${esc(timeInfo.candleProgressText)})</span>`
        : "";
      detailParts.push(`${durLabelPrefix}: ${[durCore, capPart].filter(Boolean).join(" ")}`);
    }

    if (exitLabel) {
      detailParts.push(esc(exitLabel));
    }

    const rBadgeHtml =
      isClosed && rNum !== null
        ? `<span class="lab1h-r-val ltr ${ftSignClass(rNum)}">${esc(fmtFtR(rNum, 2))}</span>`
        : "";

    const snapshotBadgeHtml = isSnapshot
      ? `<div class="drawer-snapshot-badge">🕒 ${
          isActive
            ? "بيانات وقت إشارة الدخول — خارج المسح الحالي"
            : "بيانات وقت إشارة الدخول — لقطة الصفقة المحفوظة"
        }</div>`
      : "";

    const tfTag = source === "1H" ? "1H" : "4H";
    return `
      ${snapshotBadgeHtml}
      <div class="drawer-trade-strip">
        <div class="drawer-trade-strip-top">
          <div class="lab1h-sym-wrap">
            <span class="drawer-trade-strip-label">حالة الصفقة (<span class="ltr">${esc(tfTag)}</span>)</span>
            <span class="lab1h-pill ${statusPillCls}">${esc(statusInfo.label)}</span>
          </div>
          ${rBadgeHtml}
        </div>
        ${
          detailParts.length
            ? `<div class="drawer-trade-strip-meta">${detailParts.map((p) => `<span>${p}</span>`).join("")}</div>`
            : ""
        }
      </div>
    `;
  }

  function synthesizeCandidateFromTradeRow(row, source) {
    const isLab1h = source === "1H";
    const htf = isLab1h ? "4H" : "1D";
    const entryLow = parseCsvNum(row.entry_low);
    const entryHigh = parseCsvNum(row.entry_high);
    const entryMid = parseCsvNum(row.entry_mid);
    const inv = parseCsvNum(row.invalidation);
    const t1 = parseCsvNum(row.t1);
    const t2 = parseCsvNum(row.t2);
    const liveScanPx = parseCsvNum(row.live_price_at_scan);
    const avgEntry = parseCsvNum(row.avg_entry);
    const fee = parseCsvNum(row.fee_round_trip) ?? SPOT_ROUND_TRIP_FEE;

    const isCounter = isLab1h
      ? parseCsvBool(row.is_counter_htf) || String(row.htf_alignment || "").toUpperCase() === "COUNTER_HTF"
      : parseCsvBool(row.is_counter_1d);

    const refMid = entryMid ?? (entryLow !== null && entryHigh !== null ? (entryLow + entryHigh) / 2 : avgEntry ?? liveScanPx);
    const stopRawPct = computeTradeStopPct(row);
    const riskPct =
      stopRawPct !== null ? stopRawPct + fee * 100 : null;
    const t1Pct =
      refMid !== null && refMid > 0 && t1 !== null ? ((t1 - refMid) / refMid) * 100 : null;
    const t2Pct =
      refMid !== null && refMid > 0 && t2 !== null ? ((t2 - refMid) / refMid) * 100 : null;

    const dcaSplit = parseSplitCsv(row.dca_split, [50, 50]);
    const exitSplit = parseSplitCsv(row.exit_split, isCounter ? [70, 30] : [50, 50]);

    const baRatio = parseCsvNum(row.depth_bid_ask_ratio);
    const spreadPct = parseCsvNum(row.depth_spread_pct);
    const minSideUsd = parseCsvNum(row.depth_min_side_2pct_usd);
    const covOk = parseCsvBool(row.depth_coverage_ok);
    const hasDepth = baRatio !== null || spreadPct !== null || minSideUsd !== null;

    const displayPx = liveScanPx ?? avgEntry ?? refMid ?? 0;
    return {
      symbol: String(row.symbol || "").trim().toUpperCase(),
      verdict: "BUY_STAGED",
      setup: String(row.setup || "").trim(),
      score: 7,
      price: displayPx,
      mtf: {
        available: true,
        timeframe: htf,
        cloud_pos: isCounter ? "BELOW" : "ABOVE",
        trend: isCounter ? "BEARISH" : "BULLISH",
      },
      depth: hasDepth
        ? {
            ok: true,
            bid_ask_ratio: baRatio,
            spread_pct: spreadPct,
            min_side_usdt_2pct: minSideUsd,
            coverage_pct: covOk ? 2.0 : 0,
            coverage_incomplete: !covOk,
          }
        : { ok: false },
      plan: {
        entry_zone:
          entryLow !== null && entryHigh !== null ? [entryLow, entryHigh] : [],
        entry_mid: refMid,
        invalidation: inv,
        risk_pct: riskPct,
        targets: t1 !== null && t2 !== null ? [t1, t2] : [],
        target_1_pct: t1Pct,
        target_2_pct: t2Pct,
        dca_split: dcaSplit,
        exit_split: exitSplit,
        rr_t1_net: parseCsvNum(row.rr_t1),
        rr_blended_net: parseCsvNum(row.rr_blended_net),
        live_mid_price: liveScanPx,
      },
      _snapshotGate: String(row.gate || "").trim(),
      _snapshotEntryMode: String(row.entry_mode || "").trim(),
    };
  }

  function openTradeRowDrawer(row, { source = "4H" } = {}) {
    if (!row || !row.symbol) return;
    const isLab1h = source === "1H";
    const sym = String(row.symbol || "").trim().toUpperCase();
    const statusKey = String(row.status || "").trim().toUpperCase();
    const isActive = statusKey === "OPEN" || statusKey === "PENDING";

    const liveCands = isLab1h
      ? (Array.isArray(state.lab1h.radar.data?.candidates) ? state.lab1h.radar.data.candidates : [])
      : (Array.isArray(state.payload?.candidates) ? state.payload.candidates : []);
    const meta = isLab1h
      ? state.lab1h.radar.data?.meta || { timeframe: "1H", htf: "4H" }
      : state.payload?.meta || { timeframe: "4H", htf: "1D" };

    // Case A ONLY for active (OPEN / PENDING) trades present in the current live scan.
    // Closed / unfilled / expired trades ALWAYS use Case B (exact saved CSV snapshot).
    const liveMatch = isActive
      ? liveCands.find((c) => String(c?.symbol || "").trim().toUpperCase() === sym) || null
      : null;

    haptic("light");
    if (liveMatch) {
      openDrawer(liveMatch, "details", {
        source,
        meta,
        tradeContext: { row, isSnapshotFallback: false },
      });
    } else {
      const synth = synthesizeCandidateFromTradeRow(row, source);
      openDrawer(synth, "details", {
        source,
        meta: {
          timeframe: isLab1h ? "1H" : "4H",
          htf: isLab1h ? "4H" : "1D",
          min_rr_net: toNum(meta.min_rr_net, 1.75),
        },
        tradeContext: { row, isSnapshotFallback: true },
      });
    }
  }

  function buildForwardTradesHtml(tradesState) {
    if (!tradesState || tradesState.status === "idle" || tradesState.status === "loading") {
      return `
        <div class="ft-header">
          <div class="ft-title-group">
            <h2 class="ft-title">أحدث صفقات رادار <span class="ltr">4H</span></h2>
            <span class="ft-subtitle"><span class="ltr">LIVE_BUY_STAGED</span></span>
          </div>
        </div>
        <div class="ft-empty-note">جارٍ تحميل سجل صفقات رادار 4H…</div>
      `;
    }

    const liveRows = getOrderedLive4hTrades(tradesState.rows);
    if (tradesState.status === "error" || !liveRows.length) {
      return `
        <div class="ft-header">
          <div class="ft-title-group">
            <h2 class="ft-title">أحدث صفقات رادار <span class="ltr">4H</span></h2>
            <span class="ft-subtitle"><span class="ltr">LIVE_BUY_STAGED</span></span>
          </div>
        </div>
        <div class="ft-empty-note">لا توجد صفقات مسجّلة في رادار 4H حتى الآن.</div>
      `;
    }

    const recent = liveRows.slice(0, 15);
    const itemsHtml = recent
      .map((row, idx) => {
        const { base, quote } = splitSymbol(row.symbol);
        const setupLabel = SETUP_MAP[row.setup] || row.setup || "—";
        const isCounter = parseCsvBool(row.is_counter_1d);
        const htfLabel = isCounter ? "عكس 1D" : "مع 1D";
        const stopVal = computeTradeStopPct(row);
        const stopLabel = stopVal !== null ? `${stopVal.toFixed(2)}%` : "—";
        const statusKey = String(row.status || "").trim().toUpperCase();
        const statusInfo = FT_TRADE_STATUS_LABELS[statusKey] || { label: statusKey || "—", cls: "" };
        const rNum = parseCsvNum(row.r_multiple);
        const isClosed = statusKey === "CLOSED";
        const rText = isClosed && rNum !== null ? fmtFtR(rNum, 2) : "—";
        const rCls = isClosed && rNum !== null ? ftSignClass(rNum) : "";
        const statusPillCls = isClosed
          ? rNum !== null && rNum > 0
            ? "is-closed-pos"
            : rNum !== null && rNum < 0
            ? "is-closed-neg"
            : ""
          : statusInfo.cls;
        const exitReason = String(row.exit_reason || "").trim();
        const exitLabel = exitReason ? FT_TRADE_EXIT_LABELS[exitReason] || exitReason : "";
        const timeInfo = buildTradeTimeInfo(row, "4H");
        const timeLineHtml =
          timeInfo.rowDateTime || timeInfo.rowDurationLabel
            ? `<div class="trade-row-time-line">
                ${timeInfo.rowDateTime ? `<span class="trade-time-chip ltr num">${esc(timeInfo.rowDateTime)}</span>` : ""}
                ${timeInfo.rowDurationLabel ? `<span class="trade-dur-chip">${esc(timeInfo.rowDurationLabel)}</span>` : ""}
              </div>`
            : "";

        return `
          <button class="lab1h-trade-row is-clickable" type="button" data-ft-trade-idx="${idx}" aria-label="${esc(`عرض تفاصيل صفقة ${row.symbol || ""} على رادار 4H`)}">
            <div class="lab1h-row-top">
              <div class="lab1h-sym-wrap">
                <span class="lab1h-sym ltr">${esc(base)}${quote ? `<span class="sym-quote">/${esc(quote)}</span>` : ""}</span>
                <span class="lab1h-pill is-live ltr">LIVE</span>
                <span class="lab1h-pill ${statusPillCls}">${esc(statusInfo.label)}</span>
              </div>
              <span class="lab1h-price-wrap">
                <span class="lab1h-r-val ltr ${rCls}">${esc(rText)}</span>
                <span class="trade-row-chevron" aria-hidden="true">‹</span>
              </span>
            </div>
            <div class="lab1h-row-meta">
              <span>${esc(setupLabel)} · ${esc(htfLabel)}</span>
              <span>وقف <strong class="ltr num">${esc(stopLabel)}</strong></span>
              ${exitLabel ? `<span>${esc(exitLabel)}</span>` : ""}
            </div>
            ${timeLineHtml}
          </button>
        `;
      })
      .join("");

    return `
      <div class="ft-header">
        <div class="ft-title-group">
          <h2 class="ft-title">أحدث صفقات رادار <span class="ltr">4H</span></h2>
          <span class="ft-subtitle">عرض آخر <span class="ltr num">${esc(recent.length)}</span> من <span class="ltr num">${esc(liveRows.length)}</span></span>
        </div>
      </div>
      <div class="lab1h-trades-list">${itemsHtml}</div>
    `;
  }

  function renderForwardTrades() {
    const el = document.getElementById("forwardTradesCard");
    if (!el) return;
    el.hidden = state.activeTab === "lab1h";
    el.innerHTML = buildForwardTradesHtml(state.forwardTrades);

    const ordered = getOrderedLive4hTrades(state.forwardTrades.rows).slice(0, 15);
    el.querySelectorAll("[data-ft-trade-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.ftTradeIdx);
        const row = ordered[idx];
        if (!row) return;
        openTradeRowDrawer(row, { source: "4H" });
      });
    });
  }

  async function loadForwardTrades() {
    if (state.forwardTrades.status === "idle") {
      state.forwardTrades = { status: "loading", rows: [], error: null };
      renderForwardTrades();
    }
    try {
      const url = `${FORWARD_TRADES_CSV_URL}?_=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const text = await res.text();
      state.forwardTrades = { status: "ok", rows: parseLab1hCsv(text), error: null };
    } catch (err) {
      state.forwardTrades = {
        status: "error",
        rows: [],
        error: err?.message || String(err),
      };
    }
    renderForwardTrades();
  }

  // ---------------------------------------------------------------------------
  // Isolated 1H Silent Lab Tab (Completely Separate from 4H Radar & Forward Tracker)
  // ---------------------------------------------------------------------------

  const LAB_1H_HTF_LABELS = {
    WITH_HTF: "مع 4H",
    COUNTER_HTF: "عكس 4H",
  };

  const LAB_1H_STOP_LABELS = {
    LT_2PCT: "وقف < 2%",
    GE_2PCT: "وقف ≥ 2%",
  };

  const LAB_1H_STATUS_LABELS = {
    PENDING: { label: "معلّقة", cls: "is-pending" },
    OPEN: { label: "مفتوحة", cls: "is-open" },
    CLOSED: { label: "مغلقة", cls: "" },
    UNFILLED: { label: "غير منفّذة", cls: "" },
  };

  const LAB_1H_EXIT_LABELS = {
    T2_HIT: "هدف T2",
    T1_THEN_BE: "T1 ثم تعادل",
    T1_THEN_BE_CONFLICT: "T1/تعادل (تعارض)",
    STOP_LOSS: "وقف خسارة",
    STOP_LOSS_CONFLICT: "وقف (تعارض)",
    TIMEOUT_AFTER_T1: "انتهاء 72ش بعد T1",
    TIMEOUT: "انتهاء 72ش",
    entry_expired: "انتهاء 6ش",
    expired_unfilled: "انتهاء 6ش",
    ran_to_t1_before_fill: "سبق الدخول إلى T1",
  };

  function parseLab1hCsv(text) {
    if (typeof text !== "string" || !text.trim()) return [];
    const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((l) => l.trim() !== "");
    if (lines.length < 2) return [];

    const parseLine = (line) => {
      const cols = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (inQuotes) {
          if (ch === '"' && line[i + 1] === '"') {
            cur += '"';
            i += 1;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            cur += ch;
          }
        } else if (ch === '"') {
          inQuotes = true;
        } else if (ch === ",") {
          cols.push(cur);
          cur = "";
        } else {
          cur += ch;
        }
      }
      cols.push(cur);
      return cols;
    };

    const headers = parseLine(lines[0]).map((h) => h.trim());
    const rows = [];
    for (let idx = 1; idx < lines.length; idx += 1) {
      const vals = parseLine(lines[idx]);
      if (!vals.length || (vals.length === 1 && vals[0] === "")) continue;
      const obj = {};
      headers.forEach((h, i) => {
        obj[h] = vals[i] !== undefined ? vals[i].trim() : "";
      });
      if (obj.symbol || obj.signal_id) rows.push(obj);
    }
    return rows;
  }

  function buildLab1hSnapshotHtml(radarState) {
    if (!radarState || radarState.status === "idle" || radarState.status === "loading") {
      return `
        <section class="lab1h-card">
          <div class="ft-header">
            <div class="ft-title-group">
              <h2 class="ft-title">لقطة رادار <span class="ltr">1H</span> المستقلة</h2>
              <span class="ft-subtitle"><span class="ltr">spot_radar_1h_latest.json</span></span>
            </div>
          </div>
          <div class="ft-empty-note">جارٍ تحميل بيانات رادار 1H…</div>
        </section>
      `;
    }

    if (radarState.status === "error" || !radarState.data) {
      return `
        <section class="lab1h-card">
          <div class="ft-header">
            <div class="ft-title-group">
              <h2 class="ft-title">لقطة رادار <span class="ltr">1H</span> المستقلة</h2>
              <span class="ft-subtitle"><span class="ltr">1H + 4H HTF</span></span>
            </div>
          </div>
          <div class="ft-empty-note">لا تتوفر لقطة 1H بعد — ستظهر تلقائياً بعد أول تشغيل صامت أو يدوي لفريم 1H.</div>
        </section>
      `;
    }

    const data = radarState.data;
    const meta = data.meta || {};
    const regime = data.market_regime || {};
    const gateInfo = GATE_MAP[regime.gate] || { label: regime.gate || "—", cls: "gate-selective" };
    const btc = regime.btc || {};
    const btcPos = CLOUD_POS_MAP[btc.cloud_pos] || CLOUD_POS_MAP.UNKNOWN;
    const btcHtfPos = CLOUD_POS_MAP[btc.htf_cloud_pos] || CLOUD_POS_MAP.UNKNOWN;
    const closeHm = formatEetHm(meta.candle_close_utc || meta.candle_close_eet_hm);
    const ageAr = computeAgeAr(meta.candle_close_utc);
    const decision = data.decision || {};
    const candidates = Array.isArray(data.candidates) ? data.candidates : [];

    const candsHtml = candidates.length
      ? `<div class="lab1h-cand-list">${candidates
          .slice(0, 8)
          .map((c, idx) => {
            const { base, quote } = splitSymbol(c.symbol);
            const plan = c.plan || {};
            const setupLabel = SETUP_MAP[c.setup] || c.setup || "مراقبة";
            const eZone = Array.isArray(plan.entry_zone) && plan.entry_zone.length >= 2
              ? `${fmtPrice(plan.entry_zone[0])}–${fmtPrice(plan.entry_zone[1])}`
              : "—";
            const eMid = isFiniteNum(plan.entry_mid) ? plan.entry_mid : null;
            const inv = isFiniteNum(plan.invalidation) ? plan.invalidation : null;
            const stopPct =
              eMid && inv && eMid > 0
                ? ((eMid - inv) / eMid) * 100
                : isFiniteNum(plan.risk_pct)
                ? plan.risk_pct
                : null;
            const rrBlended = isFiniteNum(plan.rr_blended_net) ? plan.rr_blended_net : plan.rr_net;
            const htfPos = String(c.mtf?.cloud_pos || "").toUpperCase();
            const isCounter = htfPos === "BELOW" || String(c.mtf?.trend || "").toUpperCase() === "BEARISH_STRONG";
            const verdictCls = c.verdict === "BUY_STAGED" ? "is-live" : c.verdict === "WAIT_TRIGGER" ? "is-pending" : "";

            return `
              <button class="lab1h-cand-row is-clickable" type="button" data-lab1h-cand-idx="${idx}" aria-label="${esc(`عرض تفاصيل ${c.symbol || ""} في مختبر 1H`)}">
                <div class="lab1h-row-top">
                  <div class="lab1h-sym-wrap">
                    <span class="lab1h-sym ltr">${esc(base)}${quote ? `<span class="sym-quote">/${esc(quote)}</span>` : ""}</span>
                    <span class="lab1h-pill ${verdictCls} ltr">${esc(c.verdict || "—")}</span>
                    <span class="lab1h-pill ltr">${esc(toNum(c.score))}/7</span>
                    <span class="lab1h-pill">${esc(isCounter ? "عكس 4H" : "مع 4H")}</span>
                  </div>
                  <span class="lab1h-price-wrap">
                    <span class="ltr num" style="font-size:12px;font-weight:700;">${esc(fmtPrice(c.price))}</span>
                    <span class="lab1h-tap-cue" aria-hidden="true">◂</span>
                  </span>
                </div>
                <div class="lab1h-row-meta">
                  <span>${esc(setupLabel)}</span>
                  <span class="ltr">دخول ${esc(eZone)}</span>
                  <span>وقف <strong class="ltr num">${stopPct !== null ? esc(`${stopPct.toFixed(2)}%`) : "—"}</strong></span>
                  <span>مدمج <strong class="ltr num">${isFiniteNum(rrBlended) ? esc(rrBlended.toFixed(2)) : "—"}</strong></span>
                </div>
              </button>
            `;
          })
          .join("")}</div>`
      : `<div class="ft-empty-note">لا توجد عملات مرشحة على فريم 1H في آخر مسح.</div>`;

    return `
      <section class="lab1h-card">
        <div class="ft-header">
          <div class="ft-title-group">
            <h2 class="ft-title">لقطة رادار <span class="ltr">1H</span> المستقلة</h2>
            <span class="ft-subtitle"><span class="ltr">${esc(meta.timeframe || "1H")} + ${esc(meta.htf || "4H")} HTF</span></span>
          </div>
          ${
            closeHm
              ? `<span class="ft-updated">شمعة <span class="ltr num">${esc(closeHm)}</span>${ageAr ? ` · ${esc(ageAr)}` : ""}</span>`
              : ""
          }
        </div>
        <div class="weather-top">
          <span class="gate-badge ${gateInfo.cls}">
            <span class="gate-dot" aria-hidden="true"></span>
            <span>${esc(gateInfo.label)}</span>
          </span>
          <span class="decision-sub ltr">${esc(decision.status || "—")}</span>
        </div>
        <div class="lab1h-meta-grid">
          <div class="lab1h-meta-box">
            <span class="lab1h-meta-label">البيتكوين (<span class="ltr">1H / 4H</span>)</span>
            <div class="lab1h-meta-val">
              <span class="ltr num">${esc(fmtPrice(btc.close))}</span>
              <span class="pos-chip ${btcPos.cls}">${esc(btcPos.short)}</span>
            </div>
            <span class="lab1h-meta-label">4H: ${esc(btcHtfPos.label)}${isFiniteNum(btc.rsi) ? ` · <span class="ltr">RSI ${btc.rsi.toFixed(1)}</span>` : ""}</span>
          </div>
          <div class="lab1h-meta-box">
            <span class="lab1h-meta-label">اتساع السوق (<span class="ltr">1H</span>)</span>
            <div class="lab1h-meta-val">
              <span>فوق السحابة</span>
              <span class="ltr num">${isFiniteNum(regime.breadth_above_cloud_pct) ? esc(`${regime.breadth_above_cloud_pct.toFixed(1)}%`) : "—"}</span>
            </div>
            <span class="lab1h-meta-label">ضغط سعري: <span class="ltr num">${isFiniteNum(regime.breadth_squeeze_pct) ? esc(`${regime.breadth_squeeze_pct.toFixed(1)}%`) : "—"}</span></span>
          </div>
        </div>
        ${candsHtml}
      </section>
    `;
  }

  function buildLab1hBreakdownsHtml(breakdowns, stats, emptyNote) {
    const hasActivity =
      (isFiniteNum(stats?.total_signals) && stats.total_signals > 0) ||
      (isFiniteNum(stats?.closed) && stats.closed > 0);

    if (!breakdowns || typeof breakdowns !== "object" || !hasActivity) {
      return `
        <details class="ft-details">
          <summary>
            <span>تفاصيل مختبر 1H (النموذج · حجم الوقف · 4H · ±2%)</span>
            <span class="ft-details-chevron" aria-hidden="true">▾</span>
          </summary>
          <div class="ft-details-body">
            <div class="ft-empty-note" style="margin-top: 8px;">${esc(emptyNote)}</div>
          </div>
        </details>
      `;
    }

    const groupsHtml = [
      buildFtBreakdownGroup("حسب النموذج", breakdowns.by_setup, (k) => SETUP_MAP[k] || k),
      buildFtBreakdownGroup("حسب حجم الوقف (<2% مقابل ≥2%)", breakdowns.by_stop_bucket, (k) => LAB_1H_STOP_LABELS[k] || k),
      buildFtBreakdownGroup("توافق 4H (HTF)", breakdowns.by_htf, (k) => LAB_1H_HTF_LABELS[k] || k),
      buildFtBreakdownGroup("حسب البوابة", breakdowns.by_gate, (k) => GATE_MAP[k]?.label || k),
      buildFtBreakdownGroup("تغطية الدفتر ±2%", breakdowns.by_depth_coverage, (k) => FT_DEPTH_LABELS[k] || k),
    ]
      .filter(Boolean)
      .join("");

    return `
      <details class="ft-details">
        <summary>
          <span>تفاصيل مختبر 1H (النموذج · الوقف · 4H · ±2%)</span>
          <span class="ft-details-chevron" aria-hidden="true">▾</span>
        </summary>
        <div class="ft-details-body">
          ${groupsHtml || '<div class="ft-empty-note" style="margin-top: 8px;">لا توجد تقسيمات متاحة حالياً.</div>'}
        </div>
      </details>
    `;
  }

  function buildLab1hSummaryHtml(summaryState) {
    if (!summaryState || summaryState.status === "idle" || summaryState.status === "loading") {
      return `
        <section class="lab1h-card">
          <div class="ft-header">
            <div class="ft-title-group">
              <h2 class="ft-title">التتبع الصامت <span class="ltr">(1H Lab)</span></h2>
              <span class="ft-subtitle"><span class="ltr">lab_1h_summary.json</span></span>
            </div>
          </div>
          <div class="ft-empty-note">جارٍ تحميل ملخص مختبر 1H…</div>
        </section>
      `;
    }

    if (summaryState.status === "error" || !summaryState.data) {
      return `
        <section class="lab1h-card">
          <div class="ft-header">
            <div class="ft-title-group">
              <h2 class="ft-title">التتبع الصامت <span class="ltr">(1H Lab)</span></h2>
              <span class="ft-subtitle"><span class="ltr">LAB_1H_BUY_STAGED</span></span>
            </div>
          </div>
          <div class="ft-empty-note">لا تتوفر بيانات التتبع الصامت لـ 1H بعد — سيُنشأ الملف تلقائياً مع أول دورة 1H حية.</div>
        </section>
      `;
    }

    const data = summaryState.data;
    const cfg = data.config || {};
    const byTrack = data.by_track || {};
    const live = byTrack.LAB_1H_BUY_STAGED || {};
    const shadow = byTrack.LAB_1H_SHADOW_RR_170_199 || null;
    const updatedHm = formatEetHm(data.updated_at_utc);

    return `
      <section class="lab1h-card">
        <div class="ft-header">
          <div class="ft-title-group">
            <h2 class="ft-title">نتائج التتبع الصامت <span class="ltr">(1H)</span></h2>
            <span class="ft-subtitle"><span class="ltr">LAB_1H_BUY_STAGED · Isolated Lab</span></span>
          </div>
          ${
            updatedHm
              ? `<span class="ft-updated">تحديث <span class="ltr num">${esc(updatedHm)}</span></span>`
              : ""
          }
        </div>
        ${buildFtSampleBadge(live, cfg)}
        ${buildFtCountersHtml(live)}
        ${buildFtMetricsHtml(
          live,
          "لم تُغلق صفقات 1H بعد — ستظهر الإحصائيات تلقائياً مع استمرار المسح الصامت."
        )}
        ${buildLab1hBreakdownsHtml(
          data.live_breakdowns,
          live,
          "لا توجد بيانات تفصيلية بعد — ستظهر مقارنات الوقف (<2% مقابل ≥2%) وتوافق 4H تلقائياً."
        )}
        ${buildFtShadowSectionHtml(shadow, cfg, "lab1h-shadow-170-199")}
        ${buildFtFooterMetaHtml(cfg)}
      </section>
    `;
  }

  function buildLab1hTradesHtml(tradesState) {
    if (!tradesState || tradesState.status === "idle" || tradesState.status === "loading") {
      return `
        <section class="lab1h-card">
          <div class="ft-header">
            <div class="ft-title-group">
              <h2 class="ft-title">سجل صفقات مختبر <span class="ltr">1H</span></h2>
              <span class="ft-subtitle"><span class="ltr">lab_1h_trades.csv</span></span>
            </div>
          </div>
          <div class="ft-empty-note">جارٍ تحميل جدول صفقات 1H…</div>
        </section>
      `;
    }

    const rows = Array.isArray(tradesState.rows) ? tradesState.rows : [];
    if (tradesState.status === "error" || !rows.length) {
      return `
        <section class="lab1h-card">
          <div class="ft-header">
            <div class="ft-title-group">
              <h2 class="ft-title">سجل صفقات مختبر <span class="ltr">1H</span></h2>
              <span class="ft-subtitle"><span class="ltr">lab_1h_trades.csv</span></span>
            </div>
          </div>
          <div class="ft-empty-note">لا توجد صفقات مسجّلة في مختبر 1H حتى الآن.</div>
        </section>
      `;
    }

    const ordered = orderTradesActiveFirst(rows);
    const recent = ordered.slice(0, 15);
    const itemsHtml = recent
      .map((row, idx) => {
        const { base, quote } = splitSymbol(row.symbol);
        const isShadow = row.track === "LAB_1H_SHADOW_RR_170_199";
        const setupLabel = SETUP_MAP[row.setup] || row.setup || "—";
        const htfLabel =
          LAB_1H_HTF_LABELS[row.htf_alignment] ||
          (parseCsvBool(row.is_counter_htf) ? "عكس 4H" : "مع 4H");
        const stopVal = computeTradeStopPct(row);
        const stopLabel = stopVal !== null ? `${stopVal.toFixed(2)}%` : "—";
        const statusKey = String(row.status || "").trim().toUpperCase();
        const statusInfo = LAB_1H_STATUS_LABELS[statusKey] || { label: statusKey || "—", cls: "" };
        const rNum = parseCsvNum(row.r_multiple);
        const isClosed = statusKey === "CLOSED";
        const rText = isClosed && rNum !== null ? fmtFtR(rNum, 2) : "—";
        const rCls = isClosed && rNum !== null ? ftSignClass(rNum) : "";
        const statusPillCls = isClosed
          ? rNum !== null && rNum > 0
            ? "is-closed-pos"
            : rNum !== null && rNum < 0
            ? "is-closed-neg"
            : ""
          : statusInfo.cls;
        const exitReason = String(row.exit_reason || "").trim();
        const exitLabel = exitReason ? LAB_1H_EXIT_LABELS[exitReason] || FT_TRADE_EXIT_LABELS[exitReason] || exitReason : "";
        const timeInfo = buildTradeTimeInfo(row, "1H");
        const timeLineHtml =
          timeInfo.rowDateTime || timeInfo.rowDurationLabel
            ? `<div class="trade-row-time-line">
                ${timeInfo.rowDateTime ? `<span class="trade-time-chip ltr num">${esc(timeInfo.rowDateTime)}</span>` : ""}
                ${timeInfo.rowDurationLabel ? `<span class="trade-dur-chip">${esc(timeInfo.rowDurationLabel)}</span>` : ""}
              </div>`
            : "";

        return `
          <button class="lab1h-trade-row is-clickable" type="button" data-lab1h-trade-idx="${idx}" aria-label="${esc(`عرض تفاصيل صفقة ${row.symbol || ""} في مختبر 1H`)}">
            <div class="lab1h-row-top">
              <div class="lab1h-sym-wrap">
                <span class="lab1h-sym ltr">${esc(base)}${quote ? `<span class="sym-quote">/${esc(quote)}</span>` : ""}</span>
                <span class="lab1h-pill ${isShadow ? "" : "is-live"} ltr">${isShadow ? "SHADOW" : "LIVE"}</span>
                <span class="lab1h-pill ${statusPillCls}">${esc(statusInfo.label)}</span>
              </div>
              <span class="lab1h-price-wrap">
                <span class="lab1h-r-val ltr ${rCls}">${esc(rText)}</span>
                <span class="trade-row-chevron" aria-hidden="true">‹</span>
              </span>
            </div>
            <div class="lab1h-row-meta">
              <span>${esc(setupLabel)} · ${esc(htfLabel)}</span>
              <span>وقف <strong class="ltr num">${esc(stopLabel)}</strong></span>
              ${exitLabel ? `<span>${esc(exitLabel)}</span>` : ""}
            </div>
            ${timeLineHtml}
          </button>
        `;
      })
      .join("");

    return `
      <section class="lab1h-card">
        <div class="ft-header">
          <div class="ft-title-group">
            <h2 class="ft-title">أحدث صفقات مختبر <span class="ltr">1H</span></h2>
            <span class="ft-subtitle">عرض آخر <span class="ltr num">${esc(recent.length)}</span> من <span class="ltr num">${esc(rows.length)}</span></span>
          </div>
        </div>
        <div class="lab1h-trades-list">${itemsHtml}</div>
      </section>
    `;
  }

  function renderLab1h() {
    const container = document.getElementById("lab1hContainer");
    const countEl = document.getElementById("lab1hCount");
    if (countEl) {
      const radarCands = Array.isArray(state.lab1h.radar.data?.candidates)
        ? state.lab1h.radar.data.candidates.length
        : null;
      const totalTrades = isFiniteNum(state.lab1h.summary.data?.counts?.total_signals)
        ? Math.trunc(state.lab1h.summary.data.counts.total_signals)
        : 0;
      countEl.textContent = String(radarCands !== null ? radarCands : totalTrades);
    }
    if (!container) return;

    container.innerHTML = `
      <div class="lab1h-banner">
        <span class="lab1h-banner-title">🧪 مختبر 1H الصامت (معزول تماماً عن 4H)</span>
        <span class="lab1h-banner-note">بيانات تجريبية مستقلة · اضغط على أي عملة أو صفقة لعرض التفاصيل الكاملة</span>
      </div>
      ${buildLab1hSnapshotHtml(state.lab1h.radar)}
      ${buildLab1hSummaryHtml(state.lab1h.summary)}
      ${buildLab1hTradesHtml(state.lab1h.trades)}
    `;

    const cands1h = Array.isArray(state.lab1h.radar.data?.candidates)
      ? state.lab1h.radar.data.candidates
      : [];
    const meta1h = state.lab1h.radar.data?.meta || {};
    container.querySelectorAll("[data-lab1h-cand-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.lab1hCandIdx);
        const cand = cands1h[idx];
        if (!cand) return;
        haptic("light");
        openDrawer(cand, "details", { source: "1H", meta: meta1h });
      });
    });

    const ordered1hTrades = orderTradesActiveFirst(
      Array.isArray(state.lab1h.trades.rows) ? state.lab1h.trades.rows : []
    ).slice(0, 15);
    container.querySelectorAll("[data-lab1h-trade-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.lab1hTradeIdx);
        const row = ordered1hTrades[idx];
        if (!row) return;
        openTradeRowDrawer(row, { source: "1H" });
      });
    });
  }

  async function loadLab1hData() {
    if (state.lab1h.radar.status === "idle") {
      state.lab1h.radar = { status: "loading", data: null, error: null };
      state.lab1h.summary = { status: "loading", data: null, error: null };
      state.lab1h.trades = { status: "loading", rows: [], error: null };
      renderLab1h();
    }

    const bust = Date.now();
    await Promise.allSettled([
      (async () => {
        try {
          const res = await fetch(`${LAB_1H_RADAR_URL}?_=${bust}`, { cache: "no-store" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (!data || typeof data !== "object" || !data.market_regime) {
            throw new Error("invalid 1H radar schema");
          }
          state.lab1h.radar = { status: "ok", data, error: null };
        } catch (err) {
          state.lab1h.radar = { status: "error", data: null, error: err?.message || String(err) };
        }
      })(),
      (async () => {
        try {
          const res = await fetch(`${LAB_1H_SUMMARY_URL}?_=${bust}`, { cache: "no-store" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (!data || typeof data !== "object" || !data.by_track) {
            throw new Error("invalid 1H lab summary schema");
          }
          state.lab1h.summary = { status: "ok", data, error: null };
        } catch (err) {
          state.lab1h.summary = { status: "error", data: null, error: err?.message || String(err) };
        }
      })(),
      (async () => {
        try {
          const res = await fetch(`${LAB_1H_TRADES_CSV_URL}?_=${bust}`, { cache: "no-store" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const text = await res.text();
          state.lab1h.trades = { status: "ok", rows: parseLab1hCsv(text), error: null };
        } catch (err) {
          state.lab1h.trades = { status: "error", rows: [], error: err?.message || String(err) };
        }
      })(),
    ]);

    renderLab1h();
  }

  // ---------------------------------------------------------------------------
  // Data Loading & Demo Preview Fallback
  // ---------------------------------------------------------------------------

  function showView(view) {
    document.getElementById("loadingState").hidden = view !== "loading";
    document.getElementById("errorState").hidden = view !== "error";
    document.getElementById("mainContent").hidden = view !== "main";
  }

  function renderAll(payload, isPreview = false) {
    state.payload = payload;
    state.isPreview = isPreview;

    const meta = payload.meta || {};
    document.getElementById("metaTimeframes").textContent = `${meta.timeframe || "4H"} + ${meta.htf || "1D"}`;

    const schemaBadge = document.getElementById("schemaBadge");
    if (payload.schema_version) {
      schemaBadge.textContent = `v${payload.schema_version}`;
      schemaBadge.hidden = false;
    }

    document.getElementById("previewBanner").hidden = !isPreview;

    renderWeather(payload);
    renderCandidates(payload);
    renderRadar(payload);
    renderForwardTracker();
    renderLab1h();
    renderFooter(payload);
    showView("main");
  }

  async function loadRadarData({ spin = false } = {}) {
    const refreshBtn = document.getElementById("refreshBtn");
    if (spin) refreshBtn.classList.add("is-spinning");
    if (!state.payload) showView("loading");

    try {
      const url = `${DATA_URL}?_=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText || ""}`.trim());
      }
      const data = await res.json();
      if (!data || typeof data !== "object" || !data.market_regime) {
        throw new Error("بنية ملف JSON غير متوقعة (حقل market_regime مفقود).");
      }
      renderAll(data, false);
    } catch (err) {
      document.getElementById("errorDetails").textContent =
        `URL: ${DATA_URL}\nError: ${err?.message || String(err)}`;
      document.getElementById("errorMessage").innerHTML =
        `تعذر قراءة الملف <span class="code-inline ltr">${esc(DATA_URL)}</span>. قد يكون الماسح لم يُصدر البيانات بعد أو الملف غير موجود على الخادم.`;
      showView("error");
    } finally {
      if (spin) setTimeout(() => refreshBtn.classList.remove("is-spinning"), 350);
    }
  }

  function makeDemoSpark(start, drift, vol, count = 48) {
    const out = [];
    let p = start;
    for (let i = 0; i < count; i++) {
      const wave = Math.sin(i * 0.42) * vol + Math.cos(i * 0.19) * vol * 0.55;
      p = p * (1 + drift / count + wave);
      out.push(Number(p.toPrecision(5)));
    }
    return out;
  }

  function buildDemoPayload() {
    const now = new Date();
    const closeUtc = new Date(Math.floor(now.getTime() / (4 * 3600 * 1000)) * 4 * 3600 * 1000);
    return {
      schema_version: "1.3.0",
      meta: {
        generated_at_utc: now.toISOString(),
        candle_close_utc: closeUtc.toISOString(),
        candle_close_eet_hm: formatEetHm(closeUtc.toISOString()),
        candle_age_ar: computeAgeAr(closeUtc.toISOString()),
        timeframe: "4H",
        htf: "1D",
        min_volume_usd: 5000000,
        min_rr_net: 2.2,
        elapsed_seconds: 14.2,
        fingerprint: "demo8f3a19",
        funnel: { usdt_trading: 392, liquid_candidates: 86, scanned: 40, setup_pool: 9, depth_checked: 6 },
      },
      market_regime: {
        gate: "SELECTIVE",
        reason_ar: "انتقائي — يشترط التفوق على BTC",
        btc: { close: 94250.5, change_24h_pct: 1.42, cloud_pos: "ABOVE", cloud_bottom: 91200, cloud_top: 93100, rsi: 56.4, rvol: 1.18 },
        eth_btc: { available: true, close: 0.03642, cloud_pos: "INSIDE", rsi: 51.2, change_7d_pct: 1.85, alt_appetite: "MIXED", htf_cloud_pos: "BELOW", htf_rsi: 46.8, htf_change_7d_pct: -0.9 },
        breadth_above_cloud_pct: 42.5,
        breadth_inside_cloud_pct: 25.0,
        breadth_below_cloud_pct: 32.5,
        breadth_squeeze_pct: 30.0,
      },
      decision: {
        status: "BUY_STAGED",
        execution_mode: "LIMIT_ONLY",
        primary_symbol: "SOLUSDT",
        reason_ar: "اكتملت شروط SOLUSDT (6/7) — دخول Limit فقط لتجنب المطاردة",
      },
      candidates: [
        {
          symbol: "SOLUSDT",
          is_watchlist: true,
          delta_status: "NEW",
          verdict: "BUY_STAGED",
          setup: "SPRING",
          score: 6,
          score_checks: { structure: true, rs_positive: true, rvol_ok: true, mtf_ok: true, depth_ok: true, rr_ok: true, trigger_closed: false },
          price: 196.4,
          change_24h_pct: 3.18,
          rsi: 58.2,
          rvol: 1.62,
          is_volume_climax: false,
          cloud_pos: "ABOVE",
          squeeze: { in_squeeze: false, mom_state: "bull_rising", bars_in_state: 3 },
          rs: { rs_24h_pct: 1.76, rs_7d_pct: 4.85, rs_eth_7d_pct: 2.95 },
          mtf: { available: true, trend: "BULLISH", cloud_pos: "ABOVE", rsi: 57.1 },
          depth: { ok: true, mid_price: 197.45, spread_pct: 0.015, coverage_pct: 2.0, bid_ask_ratio: 1.48, bid_usdt_2pct: 4250000, ask_usdt_2pct: 2870000, bid_wall: { price: 193.2, usdt: 980000 }, ask_wall: { price: 205.0, usdt: 640000 } },
          plan: {
            entry_zone: [192.6, 196.4],
            invalidation: 186.9,
            risk_pct: 4.1,
            targets: [208.5, 224.0],
            target_1_pct: 7.2,
            target_2_pct: 15.2,
            targets_source: "LIQUIDITY",
            rr_t1_net: 1.71,
            rr_net: 3.65,
            rr_blended_net: 2.68,
            live_mid_price: 197.45,
            live_risk_pct: 5.54,
            live_rr_t1_net: 0.97,
            live_rr_net: 2.06,
            live_rr_blended_net: 1.52,
            price_above_entry: true,
            dca_split: [40, 60],
            nearby_resistance: { price: 202.5, dist_pct: 3.1 },
            missing_trigger_ar: "",
          },
          sparkline_48: makeDemoSpark(185.0, 0.06, 0.008),
        },
        {
          symbol: "ARBUSDT",
          is_watchlist: false,
          delta_status: "UP",
          verdict: "WAIT_TRIGGER",
          setup: "ABSORPTION",
          score: 5,
          score_checks: { structure: true, rs_positive: true, rvol_ok: true, mtf_ok: true, depth_ok: true, rr_ok: false, trigger_closed: false },
          price: 0.8842,
          change_24h_pct: 1.94,
          rsi: 52.6,
          rvol: 1.31,
          is_volume_climax: false,
          cloud_pos: "INSIDE",
          squeeze: { in_squeeze: true, mom_state: "bear_rising", bars_in_state: 5 },
          rs: { rs_24h_pct: 0.52, rs_7d_pct: 2.15, rs_eth_7d_pct: 0.3 },
          mtf: { available: true, trend: "BEARISH_SOFT", cloud_pos: "BELOW", rsi: 43.2 },
          depth: { ok: true, mid_price: 0.8845, spread_pct: 0.032, coverage_pct: 2.0, bid_ask_ratio: 1.12, bid_usdt_2pct: 1180000, ask_usdt_2pct: 1050000 },
          plan: {
            entry_zone: [0.861, 0.8842],
            invalidation: 0.829,
            risk_pct: 5.2,
            targets: [0.945, 1.032],
            target_1_pct: 8.3,
            target_2_pct: 18.3,
            targets_source: "MIXED",
            rr_t1_net: 1.56,
            rr_net: 3.48,
            rr_blended_net: 2.52,
            live_mid_price: 0.8845,
            price_above_entry: false,
            dca_split: [40, 60],
            htf_ceiling: { price: 0.962, dist_pct: 8.8, before_t1: false },
            missing_trigger_ar: "إغلاق شمعة تأكيد فوق Tenkan",
          },
          sparkline_48: makeDemoSpark(0.84, 0.05, 0.011),
        },
        {
          symbol: "SUIUSDT",
          is_watchlist: true,
          delta_status: "SAME",
          verdict: "WAIT_TRIGGER",
          setup: "PRE_BREAKOUT",
          score: 5,
          score_checks: { structure: false, rs_positive: true, rvol_ok: true, mtf_ok: true, depth_ok: true, rr_ok: true, trigger_closed: true },
          price: 4.182,
          change_24h_pct: -0.64,
          rsi: 54.0,
          rvol: 1.05,
          is_volume_climax: false,
          cloud_pos: "ABOVE",
          squeeze: { in_squeeze: true, mom_state: "bull_rising", bars_in_state: 6 },
          rs: { rs_24h_pct: -2.06, rs_7d_pct: 6.4, rs_eth_7d_pct: 4.5 },
          mtf: { available: true, trend: "BULLISH", cloud_pos: "ABOVE", rsi: 61.0 },
          depth: { ok: true, mid_price: 4.183, spread_pct: 0.022, coverage_pct: 2.0, bid_ask_ratio: 0.96, bid_usdt_2pct: 1840000, ask_usdt_2pct: 1915000 },
          plan: {
            entry_zone: [4.085, 4.182],
            invalidation: 3.94,
            risk_pct: 4.9,
            targets: [4.46, 4.82],
            target_1_pct: 7.9,
            target_2_pct: 16.6,
            targets_source: "ATR_PROJECTED",
            rr_t1_net: 1.57,
            rr_net: 3.35,
            rr_blended_net: 2.46,
            live_mid_price: 4.183,
            price_above_entry: false,
            dca_split: [50, 50],
            missing_trigger_ar: "اختراق قمة السحابة بفوليوم 1.3x",
          },
          sparkline_48: makeDemoSpark(4.22, -0.01, 0.009),
        },
      ],
      radar_groups: {
        accumulation_sweep: ["SOLUSDT", "ARBUSDT", "OPUSDT"],
        fresh_breakout: ["LINKUSDT", "INJUSDT"],
        pre_breakout_trend: ["SUIUSDT", "AVAXUSDT", "NEARUSDT"],
        squeeze_coiling: ["SUIUSDT", "ARBUSDT", "DOTUSDT", "ATOMUSDT"],
        top_rs_btc: ["SUIUSDT", "SOLUSDT", "LINKUSDT", "RENDERUSDT"],
      },
      rejected: [
        { symbol: "DOGEUSDT", reason_ar: "ارتباط بـ SOLUSDT · 0.89" },
        { symbol: "PEPEUSDT", reason_ar: "بعيدة +9.4% عن السحابة" },
      ],
      top_coins_summary: [
        { symbol: "SOLUSDT", price: 196.4, change_24h_pct: 3.18, cloud_pos: "ABOVE", rsi: 58.2, rs_7d_pct: 4.85, is_watchlist: true },
        { symbol: "ARBUSDT", price: 0.8842, change_24h_pct: 1.94, cloud_pos: "INSIDE", rsi: 52.6, rs_7d_pct: 2.15, squeeze_bars: 5 },
        { symbol: "SUIUSDT", price: 4.182, change_24h_pct: -0.64, cloud_pos: "ABOVE", rsi: 54.0, rs_7d_pct: 6.4, squeeze_bars: 6, is_watchlist: true },
        { symbol: "OPUSDT", price: 1.842, change_24h_pct: 1.12, cloud_pos: "INSIDE", rsi: 48.7, rs_7d_pct: 0.8 },
        { symbol: "LINKUSDT", price: 24.65, change_24h_pct: 4.1, cloud_pos: "ABOVE", rsi: 61.3, rs_7d_pct: 3.9 },
        { symbol: "INJUSDT", price: 26.8, change_24h_pct: 2.4, cloud_pos: "ABOVE", rsi: 55.9, rs_7d_pct: 1.4 },
        { symbol: "AVAXUSDT", price: 39.25, change_24h_pct: 0.85, cloud_pos: "ABOVE", rsi: 53.2, rs_7d_pct: 1.1 },
        { symbol: "NEARUSDT", price: 5.72, change_24h_pct: -1.1, cloud_pos: "INSIDE", rsi: 46.5, rs_7d_pct: -0.4 },
        { symbol: "DOTUSDT", price: 7.18, change_24h_pct: 0.35, cloud_pos: "BELOW", rsi: 44.1, rs_7d_pct: -1.8, squeeze_bars: 7 },
        { symbol: "ATOMUSDT", price: 6.95, change_24h_pct: 0.12, cloud_pos: "BELOW", rsi: 43.0, rs_7d_pct: -2.1, squeeze_bars: 5 },
        { symbol: "RENDERUSDT", price: 7.88, change_24h_pct: 5.2, cloud_pos: "ABOVE", rsi: 60.8, rs_7d_pct: 3.1 },
      ],
    };
  }

  // ---------------------------------------------------------------------------
  // Event Binding & Boot
  // ---------------------------------------------------------------------------

  function bindEvents() {
    // Top tabs
    document.querySelectorAll(".seg-btn[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.tab;
        if (next === state.activeTab) return;
        haptic("selection");
        state.activeTab = next;
        document.querySelectorAll(".seg-btn[data-tab]").forEach((b) => {
          const active = b.dataset.tab === next;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", String(active));
        });
        document.getElementById("panelCandidates").hidden = next !== "candidates";
        document.getElementById("panelRadar").hidden = next !== "radar";
        const panelLab1h = document.getElementById("panelLab1h");
        if (panelLab1h) panelLab1h.hidden = next !== "lab1h";
        const ftCard = document.getElementById("forwardTrackerCard");
        if (ftCard) ftCard.hidden = next === "lab1h";
        const ftTradesCard = document.getElementById("forwardTradesCard");
        if (ftTradesCard) ftTradesCard.hidden = next === "lab1h";
      });
    });

    // Refresh / retry / demo buttons
    document.getElementById("refreshBtn").addEventListener("click", () => {
      haptic("light");
      loadRadarData({ spin: true });
      loadForwardTracker();
      loadForwardTrades();
      loadNearMissTracker();
      loadLab1hData();
    });
    document.getElementById("errorRetryBtn").addEventListener("click", () => {
      haptic("light");
      loadRadarData({ spin: true });
      loadForwardTracker();
      loadForwardTrades();
      loadNearMissTracker();
      loadLab1hData();
    });
    document.getElementById("retryLiveBtn").addEventListener("click", () => {
      haptic("light");
      loadRadarData({ spin: true });
      loadForwardTracker();
      loadForwardTrades();
      loadNearMissTracker();
      loadLab1hData();
    });
    document.getElementById("loadDemoBtn").addEventListener("click", () => {
      haptic("medium");
      renderAll(buildDemoPayload(), true);
    });

    // Radar search
    const searchInput = document.getElementById("radarSearchInput");
    const clearBtn = document.getElementById("radarSearchClear");
    searchInput.addEventListener("input", () => {
      state.radarSearch = searchInput.value;
      clearBtn.hidden = !searchInput.value;
      if (state.payload) renderRadar(state.payload);
    });
    clearBtn.addEventListener("click", () => {
      searchInput.value = "";
      state.radarSearch = "";
      clearBtn.hidden = true;
      if (state.payload) renderRadar(state.payload);
      searchInput.focus();
    });

    // Drawer controls
    document.getElementById("drawerCloseBtn").addEventListener("click", () => {
      haptic("light");
      closeDrawer();
    });
    document.getElementById("drawerBackdrop").addEventListener("click", (e) => {
      if (e.target.id === "drawerBackdrop") closeDrawer();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.activeCandidate) closeDrawer();
    });
    document.querySelectorAll(".drawer-tab-btn[data-drawer-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic("selection");
        state.drawerTab = btn.dataset.drawerTab;
        renderDrawer();
      });
    });

    // Keyboard activation for candidate cards
    document.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.classList?.contains("cand-card")) {
        e.target.click();
      }
    });
  }

  function boot() {
    initTelegram();
    bindEvents();
    renderNearMissWatchlist();
    loadRadarData();
    loadForwardTracker();
    loadForwardTrades();
    loadNearMissTracker();
    loadLab1hData();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();

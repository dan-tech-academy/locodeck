/*!
 * locodeck in-context SDK — zero dependency, no build step.
 *
 * Usage:
 *   <script src="https://locodeck.app/sdk/locodeck.js"></script>
 *   <script>
 *     Locodeck.init({
 *       baseUrl: "https://locodeck.app",
 *       project: "my-app",
 *       apiKey: "ldk_prj_...",      // read scope to load, write scope to edit
 *       language: "vi",
 *       namespace: "default",       // optional
 *       edit: true,                 // Alt + click any translated text to edit it
 *     });
 *     Locodeck.load();              // fetch + apply to all [data-lk] elements
 *   </script>
 *
 * Markup: <span data-lk="home.title">Fallback text</span>
 */
(function () {
  "use strict";

  var state = {
    cfg: null,
    bundle: {},
    editor: null,
    listening: false,
  };

  function cfg() {
    if (!state.cfg) throw new Error("Locodeck.init() must be called first");
    return state.cfg;
  }

  function api(path, opts, cOverride) {
    opts = opts || {};
    var c = cOverride || cfg();
    var headers = { authorization: "Bearer " + c.apiKey };
    if (opts.body) headers["content-type"] = "application/json";
    return fetch(c.baseUrl.replace(/\/+$/, "") + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          if (!res.ok) throw new Error((data.error && data.error.message) || "locodeck http " + res.status);
          return data;
        });
    });
  }

  // Minimal ICU: simple {var} placeholders and one-level {n, plural, ...} and {n, selectordinal, ...}
  // blocks. worker/icu.ts reads a text the same way and says why: change both together.

  // A quoted brace is a brace only where the braces do not work out otherwise: l'{name} has a
  // placeholder. In a quote, characters that no text has stand for the mark and for { } # '
  var HIDDEN = ["\uFDD0", "\uFDD1", "\uFDD2", "\uFDD3", "\uFDD4"];
  var SHOWN = ["", "{", "}", "#", "'"];

  function hide(sign) {
    return HIDDEN[SHOWN.indexOf(sign)];
  }

  function hideQuotes(text) {
    return text.replace(/''|'[{}](?:[^'\w\u0080-\uffff]|'')*'(?!')/g, function (quote) {
      if (quote === "''") return hide("") + hide("'");
      return hide("") + quote.slice(1, -1).replace(/''/g, hide("") + hide("'")).replace(/[{}#]/g, hide) + hide("");
    });
  }

  function showQuotes(text) {
    return text.replace(/[\uFDD0-\uFDD4]/g, function (mark) {
      return SHOWN[HIDDEN.indexOf(mark)];
    });
  }

  // the text with its quotes hidden where only that works out, else as it stands
  function readable(text) {
    if (!/'[{}]/.test(text) || worksOut(text)) return text;
    var hidden = hideQuotes(text);
    return worksOut(hidden) ? hidden : text;
  }

  function worksOut(text) {
    var depth = 0;
    for (var i = 0; i < text.length && depth >= 0; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
    }
    var blocks = blocksOf(text);
    return (
      depth === 0 &&
      !blocks.malformed &&
      blocks.every(function (b) {
        return b.ordinal || "other" in b.cases;
      })
    );
  }

  // The plurals and ordinals of a text. A malformed plural ends the list, so the rest stays as it is.
  function blocksOf(text) {
    var blocks = [];
    var re = /\{\s*([A-Za-z_]\w*)\s*,\s*(plural|selectordinal)\s*,(?:\s*offset:\s*(\d+))?/g;
    var m;
    while ((m = re.exec(text))) {
      var b = { name: m[1], ordinal: m[2] !== "plural", offset: Number(m[3] || 0), start: m.index, end: 0, cases: {} };
      var from = re.lastIndex;
      var name = "";
      var bodyStart = 0;
      var depth = 1;
      for (var i = from; i < text.length && depth > 0; i++) {
        if (text[i] !== "{" && text[i] !== "}") continue;
        var opens = text[i] === "{";
        if (depth === 1) {
          name = text.slice(from, i).trim();
          if (!b.ordinal && !(opens ? /^(?:[A-Za-z]+|=\d+)$/ : /^$/).test(name)) break;
          bodyStart = i + 1;
        }
        depth += opens ? 1 : -1;
        if (depth === 1 && !opens) {
          b.cases[name.split(/[\s,]+/).pop()] = text.slice(bodyStart, i);
          from = i + 1;
        }
      }
      if (depth > 0) {
        if (b.ordinal) continue;
        blocks.malformed = true;
        break;
      }
      b.end = i;
      blocks.push(b);
    }
    return blocks;
  }

  function fillVars(text, vars) {
    return text.replace(/\{\s*([A-Za-z_]\w*)\s*\}/g, function (_, n) {
      return vars[n] === undefined ? "{" + n + "}" : String(vars[n]);
    });
  }

  function formOf(count, ordinal, lang) {
    try {
      return new Intl.PluralRules(lang, { type: ordinal ? "ordinal" : "cardinal" }).select(count);
    } catch (e) {
      return count === 1 ? "one" : "other";
    }
  }

  // An exact case is about the number itself. The form and #, which prints it, are about what the
  // offset leaves of it. '#' is a plain #.
  function formatText(text, vars, lang) {
    var read = readable(text);
    var out = "";
    var at = 0;
    blocksOf(read).forEach(function (b) {
      var count = Number(vars[b.name]);
      // one inside another is left as it is
      if (b.start < at || !isFinite(count)) return;
      var rest = count - b.offset;
      var name = ["=" + count, formOf(rest, b.ordinal, lang), "other"].find(function (n) {
        return n in b.cases;
      });
      var body = (b.cases[name] || "").replace(/'#'|#/g, function (mark) {
        return mark === "#" ? String(rest) : "#";
      });
      out += read.slice(at, b.start) + fillVars(body, vars);
      at = b.end;
    });
    out = fillVars(out + read.slice(at), vars);
    return read === text ? out : showQuotes(out);
  }

  function t(key, fallback, vars) {
    var v = state.bundle[key];
    var text = v !== undefined && v !== "" ? v : fallback !== undefined ? fallback : key;
    return vars ? formatText(text, vars, cfg().language) : text;
  }

  function apply(root) {
    var els = (root || document).querySelectorAll("[data-lk]");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var key = el.getAttribute("data-lk");
      if (!el.hasAttribute("data-lk-fb")) el.setAttribute("data-lk-fb", el.textContent);
      el.textContent = t(key, el.getAttribute("data-lk-fb"));
    }
  }

  function load() {
    var c = cfg();
    var ns = c.namespace ? "&namespace=" + encodeURIComponent(c.namespace) : "";
    return api(
      "/v1/projects/" +
        encodeURIComponent(c.project) +
        "/export?language=" +
        encodeURIComponent(c.language) +
        "&format=flat-json" +
        ns,
    ).then(function (bundle) {
      state.bundle = bundle && typeof bundle === "object" ? bundle : {};
      apply();
      return Object.keys(state.bundle).length;
    });
  }

  function setLanguage(lang) {
    cfg().language = lang;
    return load();
  }

  // ---------- in-context editing ----------
  // While Alt is held every text of the project is tinted; a click on one opens the editor. Its look is
  // the same on any page: dark, in the page's own font.

  var CSS =
    ":where(body.lk-armed [data-lk]){border-radius:8px}" +
    "body.lk-armed [data-lk]{cursor:text;box-shadow:inset 0 0 0 100vmax rgba(54,101,228,.22),0 0 0 4px rgba(54,101,228,.22)}" +
    "#lk-editor{position:fixed;z-index:2147483647;right:16px;bottom:16px;box-sizing:border-box;width:min(400px,calc(100vw - 32px));" +
    "display:grid;gap:14px;margin:0;padding:24px 20px 20px;border:0;border-radius:40px;background:#1c2647;color:#f4f3fc;" +
    "font-family:inherit;font-size:16px;font-weight:500;line-height:1.35;letter-spacing:normal;text-align:start;box-shadow:0 18px 48px rgba(5,7,15,.36)}" +
    "#lk-editor button,#lk-editor textarea{all:unset;box-sizing:border-box}" +
    "#lk-editor .lk-top{display:flex;align-items:flex-start;gap:12px;padding-left:8px}" +
    "#lk-editor .lk-names{flex:1;min-width:0;overflow-wrap:anywhere}" +
    "#lk-editor .lk-key{color:#b9c0de;font:14px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}" +
    "#lk-editor .lk-source{margin-top:4px;font-size:19px;font-weight:700;line-height:1.25}" +
    "#lk-editor .lk-field{display:block;padding:12px 20px 14px;border-radius:26px;background:#303a5c;cursor:text;transition:background-color .2s}" +
    "#lk-editor .lk-field:focus-within{background:#445181}" +
    "#lk-editor .lk-label{display:block;color:#d3d8ee;font-size:13px;font-weight:600}" +
    "#lk-editor textarea{display:block;width:100%;min-height:52px;max-height:40vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:17px;field-sizing:content}" +
    "#lk-editor button{display:grid;place-items:center;cursor:pointer;text-align:center;transition:background-color .2s,border-radius .3s}" +
    "#lk-editor .lk-close{flex:none;width:44px;height:44px;margin:-8px -4px 0 0;border-radius:22px}" +
    "#lk-editor .lk-close:hover{background:#303a5c}" +
    "#lk-editor .lk-save{height:60px;border-radius:30px;background:#b5c4ff;color:#002571;font-size:18px;font-weight:700}" +
    "#lk-editor .lk-save:hover{background:#d0d9ff}" +
    "#lk-editor .lk-save:active{border-radius:18px}" +
    "#lk-editor button:focus-visible{outline:3px solid #f4f3fc;outline-offset:3px}" +
    "#lk-editor .lk-status{padding:0 8px;color:#ffb4ab;font-weight:600;overflow-wrap:anywhere}" +
    "#lk-editor .lk-status:empty{display:none}" +
    "@media (prefers-reduced-motion:no-preference){#lk-editor{animation:lk-in .45s cubic-bezier(.38,1.21,.22,1)}" +
    "@keyframes lk-in{from{opacity:0;transform:translateY(32px) scale(.94)}}}";

  function ensureStyle() {
    if (document.getElementById("lk-style")) return;
    var st = document.createElement("style");
    st.id = "lk-style";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // "Tiếng Việt" for vi: a language calls itself what its readers call it
  function languageName(tag) {
    try {
      return new Intl.DisplayNames([tag], { type: "language" }).of(tag) || tag;
    } catch (e) {
      return tag;
    }
  }

  function closeEditor() {
    if (state.editor) {
      state.editor.remove();
      state.editor = null;
    }
  }

  function openEditor(el) {
    ensureStyle();
    closeEditor();
    var key = el.getAttribute("data-lk");
    // snapshot the config: a reconnect (init/setLanguage) while the editor is
    // open must not redirect this key's save to the new project/language
    var snap = {
      baseUrl: cfg().baseUrl,
      project: cfg().project,
      apiKey: cfg().apiKey,
      language: cfg().language,
      namespace: cfg().namespace,
    };
    var box = document.createElement("div");
    box.id = "lk-editor";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Edit " + key);
    box.innerHTML =
      '<div class="lk-top"><div class="lk-names"><div class="lk-key"></div><div class="lk-source"></div></div>' +
      '<button type="button" class="lk-close" aria-label="Close"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div>' +
      '<label class="lk-field"><span class="lk-label"></span><textarea dir="auto" spellcheck="false"></textarea></label>' +
      '<div class="lk-status" role="alert"></div>' +
      '<button type="button" class="lk-save">Save</button>';
    box.querySelector(".lk-key").textContent = key;
    box.querySelector(".lk-label").textContent = languageName(snap.language);
    var textarea = box.querySelector("textarea");
    var save = box.querySelector(".lk-save");
    var status = box.querySelector(".lk-status");
    textarea.value = el.textContent;
    textarea.lang = snap.language;
    // the text the page was written with, when this is a translation of it
    var source = el.getAttribute("data-lk-fb") || "";
    if (source !== el.textContent) box.querySelector(".lk-source").textContent = source;

    var saving = false;
    function submit() {
      if (saving) return;
      saving = true;
      save.textContent = "Saving";
      status.textContent = "";
      api("/v1/projects/" + encodeURIComponent(snap.project) + "/translations", {
        method: "PUT",
        body: {
          key: key,
          namespace: snap.namespace || "default",
          language: snap.language,
          text: textarea.value,
        },
      }, snap)
        .then(function () {
          state.bundle[key] = textarea.value;
          apply();
          save.textContent = "Saved";
          setTimeout(function () {
            if (state.editor === box) closeEditor();
          }, 400);
        })
        .catch(function (e) {
          saving = false;
          save.textContent = "Save";
          status.textContent = String(e.message || e);
        });
    }
    save.addEventListener("click", submit);
    box.querySelector(".lk-close").addEventListener("click", closeEditor);
    // Enter saves, Shift + Enter starts a new line
    textarea.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      submit();
    });

    document.body.appendChild(box);
    state.editor = box;
    textarea.focus();
  }

  function listen() {
    if (state.listening) return;
    state.listening = true;
    var arm = function (on) {
      document.body.classList.toggle("lk-armed", on && state.cfg.edit);
    };
    document.addEventListener("keydown", function (e) {
      if (e.key === "Alt") arm(true);
      if (e.key === "Escape") closeEditor();
    });
    document.addEventListener("keyup", function (e) {
      if (e.key === "Alt") arm(false);
    });
    // Alt + Tab leaves the page before the key comes up
    window.addEventListener("blur", function () {
      arm(false);
    });
    document.addEventListener(
      "click",
      function (e) {
        if (!e.altKey || !state.cfg.edit) return;
        var el = e.target && e.target.closest ? e.target.closest("[data-lk]") : null;
        if (!el) return;
        e.preventDefault();
        e.stopPropagation();
        openEditor(el);
      },
      true,
    );
  }

  function init(options) {
    if (!options || !options.baseUrl || !options.project || !options.apiKey || !options.language) {
      throw new Error("Locodeck.init requires: baseUrl, project, apiKey, language");
    }
    closeEditor();
    state.cfg = {
      baseUrl: options.baseUrl,
      project: options.project,
      apiKey: options.apiKey,
      language: options.language,
      namespace: options.namespace || "default",
      edit: options.edit !== false,
    };
    ensureStyle();
    if (state.cfg.edit) listen();
  }

  window.Locodeck = {
    version: "0.12.0",
    init: init,
    load: load,
    t: t,
    apply: apply,
    setLanguage: setLanguage,
  };
})();

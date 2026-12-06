/*!
 * locodeck in-context SDK — zero dependency, no build step.
 *
 * Usage:
 *   <script src="https://locodeck.dan-tran.workers.dev/sdk/locodeck.js"></script>
 *   <script>
 *     Locodeck.init({
 *       baseUrl: "https://locodeck.dan-tran.workers.dev",
 *       project: "my-app",
 *       apiKey: "ldk_prj_...",      // read scope to load, write scope to edit
 *       language: "vi",
 *       namespace: "default",       // optional
 *       edit: true,                 // alt+click any translated text to edit it
 *     });
 *     await Locodeck.load();        // fetch + apply to all [data-lk] elements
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

  // minimal ICU: simple {var} placeholders and one-level {n, plural, ...} blocks
  function pluralBlocks(text) {
    var blocks = [];
    var re = /\{\s*([A-Za-z_]\w*)\s*,\s*plural\s*,/g;
    var m;
    while ((m = re.exec(text))) {
      var i = m.index + m[0].length;
      var cases = {};
      for (;;) {
        while (i < text.length && /\s/.test(text[i])) i++;
        if (text[i] === "}") {
          i++;
          break;
        }
        var sel = /^([A-Za-z]+|=\d+)\s*\{/.exec(text.slice(i));
        if (!sel) return blocks; // malformed: leave as-is
        i += sel[0].length;
        var depth = 1;
        var bodyStart = i;
        while (i < text.length && depth > 0) {
          if (text[i] === "{") depth++;
          else if (text[i] === "}") depth--;
          i++;
        }
        cases[sel[1]] = text.slice(bodyStart, i - 1);
      }
      blocks.push({ name: m[1], start: m.index, end: i, cases: cases });
    }
    return blocks;
  }

  function formatText(text, vars, lang) {
    var out = text;
    var blocks = pluralBlocks(text);
    for (var bi = 0; bi < blocks.length; bi++) {
      var b = blocks[bi];
      var count = Number(vars[b.name]);
      if (!isFinite(count)) continue;
      var cat = "other";
      try {
        cat = new Intl.PluralRules(lang).select(count);
      } catch (e) {
        cat = count === 1 ? "one" : "other";
      }
      var body = b.cases["=" + count] || b.cases[cat] || b.cases.other || "";
      var rendered = body.replace(/#/g, String(count)).replace(/\{\s*([A-Za-z_]\w*)\s*\}/g, function (_, n) {
        return vars[n] === undefined ? "{" + n + "}" : String(vars[n]);
      });
      out = out.slice(0, b.start) + rendered + out.slice(b.end);
    }
    return out.replace(/\{\s*([A-Za-z_]\w*)\s*\}/g, function (_, n) {
      return vars[n] === undefined ? "{" + n + "}" : String(vars[n]);
    });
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

  function ensureStyle() {
    if (document.getElementById("lk-style")) return;
    var st = document.createElement("style");
    st.id = "lk-style";
    st.textContent =
      "body.lk-armed [data-lk]{outline:2px dashed #0a84ff;outline-offset:1px;cursor:text}" +
      "#lk-editor{position:fixed;z-index:2147483647;right:16px;bottom:16px;width:340px;background:#fff;color:#111;" +
      "border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.3);padding:14px;font:14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}" +
      "#lk-editor .lk-key{font-weight:600;word-break:break-all}" +
      "#lk-editor textarea{width:100%;box-sizing:border-box;min-height:72px;margin:8px 0;padding:8px;border:1px solid #ddd;border-radius:8px;font:inherit;resize:vertical}" +
      "#lk-editor button{padding:6px 14px;border:0;border-radius:8px;cursor:pointer;font:inherit}" +
      "#lk-editor .lk-save{background:#0071e3;color:#fff}" +
      "#lk-editor .lk-cancel{background:#eee;color:#333;margin-left:6px}" +
      "#lk-editor .lk-status{margin-top:8px;font-size:12px;color:#666;min-height:14px}";
    document.head.appendChild(st);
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
    box.innerHTML =
      '<div class="lk-key"></div>' +
      "<textarea></textarea>" +
      '<div><button class="lk-save">Save</button><button class="lk-cancel">Cancel</button></div>' +
      '<div class="lk-status"></div>';
    box.querySelector(".lk-key").textContent = key;
    var textarea = box.querySelector("textarea");
    textarea.value = el.textContent;
    var status = box.querySelector(".lk-status");

    box.querySelector(".lk-cancel").addEventListener("click", closeEditor);
    box.querySelector(".lk-save").addEventListener("click", function () {
      status.textContent = "Saving…";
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
          status.textContent = "Saved";
          setTimeout(closeEditor, 400);
        })
        .catch(function (e) {
          status.textContent = String(e.message || e);
        });
    });

    document.body.appendChild(box);
    state.editor = box;
    textarea.focus();
  }

  function armEditing() {
    document.addEventListener("keydown", function (e) {
      if (e.key === "Alt") document.body.classList.add("lk-armed");
      if (e.key === "Escape") closeEditor();
    });
    document.addEventListener("keyup", function (e) {
      if (e.key === "Alt") document.body.classList.remove("lk-armed");
    });
    document.addEventListener(
      "click",
      function (e) {
        if (!e.altKey) return;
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
    if (state.cfg.edit) armEditing();
  }

  window.Locodeck = {
    version: "0.2.0",
    init: init,
    load: load,
    t: t,
    apply: apply,
    setLanguage: setLanguage,
  };
})();

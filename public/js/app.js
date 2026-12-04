import { api, apiText, apiUpload, apiBlobUrl, getToken, setToken } from "./api.js";

const app = document.getElementById("app");

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

function toast(msg, isError = false) {
  const el = document.createElement("div");
  el.className = `notice${isError ? " error" : ""}`;
  el.style.position = "fixed";
  el.style.bottom = "20px";
  el.style.left = "50%";
  el.style.transform = "translateX(-50%)";
  el.style.zIndex = "100";
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function openDialog(innerHtml) {
  const back = document.createElement("div");
  back.className = "dialog-backdrop";
  back.innerHTML = `<div class="dialog" role="dialog">${innerHtml}</div>`;
  back.addEventListener("click", (e) => {
    if (e.target === back) back.remove();
  });
  document.body.appendChild(back);
  const first = back.querySelector("input, textarea, select, button");
  if (first) first.focus();
  return back;
}

function nav(slug) {
  const parts = [`<span class="brand">locodeck</span>`];
  if (getToken()) {
    parts.push(`<a href="#/projects">Projects</a>`);
    if (slug) {
      parts.push(`<span class="muted">/</span>`);
      parts.push(`<a href="#/p/${esc(slug)}">${esc(slug)}</a>`);
    }
    parts.push(`<span class="grow"></span>`);
    parts.push(`<a href="#" id="logout">Log out</a>`);
  }
  return `<div class="topnav">${parts.join("")}</div>`;
}

function bindNav() {
  const lo = document.getElementById("logout");
  if (lo)
    lo.onclick = async (e) => {
      e.preventDefault();
      try {
        await api("/v1/auth/logout", { method: "POST" });
      } catch {}
      setToken("");
      location.hash = "#/login";
    };
}

function tabs(slug, active) {
  const t = [
    ["", "Translations"],
    ["/languages", "Languages"],
    ["/io", "Import / Export"],
    ["/settings", "Settings"],
  ];
  return `<div class="topnav" style="padding-bottom:18px">${t
    .map(
      ([s, label]) =>
        `<a href="#/p/${esc(slug)}${s}" class="${s === active ? "active" : ""}">${label}</a>`,
    )
    .join("")}</div>`;
}

// ---------- login ----------

async function viewLogin() {
  let mode = "login";
  app.innerHTML = `
    <div class="center-box">
      <h1 style="text-align:center">locodeck</h1>
      <p class="muted" style="text-align:center;margin-top:0">Translation management, self-hosted.</p>
      <div class="card">
        <div class="notice error hidden" id="err"></div>
        <label>Email</label>
        <input id="email" type="email" autocomplete="email" />
        <label>Password</label>
        <input id="password" type="password" autocomplete="current-password" />
        <label id="name-label" class="hidden">Name</label>
        <input id="name" class="hidden" />
        <div class="row" style="margin-top:18px">
          <button class="primary grow" id="submit">Log in</button>
        </div>
        <div class="row" style="margin-top:12px;justify-content:center">
          <a href="#" id="toggle" class="muted">Create an account</a>
        </div>
      </div>
    </div>`;

  const submit = document.getElementById("submit");
  const toggle = document.getElementById("toggle");
  const errBox = document.getElementById("err");
  toggle.onclick = (e) => {
    e.preventDefault();
    mode = mode === "login" ? "signup" : "login";
    submit.textContent = mode === "login" ? "Log in" : "Sign up";
    toggle.textContent = mode === "login" ? "Create an account" : "Have an account? Log in";
    document.getElementById("name-label").classList.toggle("hidden", mode === "login");
    document.getElementById("name").classList.toggle("hidden", mode === "login");
  };
  submit.onclick = async () => {
    errBox.classList.add("hidden");
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value;
    const name = document.getElementById("name").value.trim();
    submit.disabled = true;
    try {
      const body = mode === "login" ? { email, password } : { email, password, name };
      const res = await api(`/v1/auth/${mode}`, { method: "POST", body });
      setToken(res.token);
      location.hash = "#/projects";
    } catch (e2) {
      errBox.textContent = e2.message;
      errBox.classList.remove("hidden");
    } finally {
      submit.disabled = false;
    }
  };
  document.getElementById("password").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit.click();
  });
}

// ---------- projects ----------

async function viewProjects() {
  app.innerHTML = nav("") + `<div class="row"><h1 class="grow">Projects</h1><button class="primary" id="create">New project</button></div><div id="list"></div>`;
  bindNav();
  const list = document.getElementById("list");
  try {
    const res = await api("/v1/projects");
    list.innerHTML =
      res.data.length === 0
        ? `<p class="muted">No projects yet.</p>`
        : res.data
            .map(
              (p) => `
        <a class="project-link" href="#/p/${esc(p.slug)}">
          <div class="card">
            <h2 style="margin:0">${esc(p.name)}</h2>
            <div class="muted">${esc(p.slug)}</div>
          </div>
        </a>`,
            )
            .join("");
  } catch (e) {
    if (e.status === 401) return (location.hash = "#/login");
    list.innerHTML = `<div class="notice error">${esc(e.message)}</div>`;
  }

  document.getElementById("create").onclick = () => {
    const d = openDialog(`
      <h2>New project</h2>
      <div class="notice error hidden" id="derr"></div>
      <label>Name</label><input id="pname" />
      <label>Slug (optional)</label><input id="pslug" placeholder="auto from name" />
      <label>Base language</label><input id="pbase" value="en" />
      <div class="actions"><button id="cancel">Cancel</button><button class="primary" id="ok">Create</button></div>`);
    d.querySelector("#cancel").onclick = () => d.remove();
    d.querySelector("#ok").onclick = async () => {
      const body = {
        name: d.querySelector("#pname").value.trim(),
        slug: d.querySelector("#pslug").value.trim(),
        base_language: d.querySelector("#pbase").value.trim() || "en",
      };
      if (!body.slug) delete body.slug;
      try {
        const res = await api("/v1/projects", { method: "POST", body });
        d.remove();
        location.hash = `#/p/${res.slug}`;
      } catch (e) {
        const eb = d.querySelector("#derr");
        eb.textContent = e.message;
        eb.classList.remove("hidden");
      }
    };
  };
}

// ---------- translations grid ----------

const gridState = {};

async function viewTranslations(slug) {
  app.innerHTML =
    nav(slug) +
    tabs(slug, "") +
    `<div id="statstrip"></div>
     <div class="card">
       <div class="gridhead">
         <span id="langchips" class="row" style="gap:6px;margin:0"></span>
         <input type="search" id="q" placeholder="Search keys" />
         <select id="statef">
           <option value="">all states</option>
           <option value="translated">translated</option>
           <option value="reviewed">reviewed</option>
           <option value="untranslated">untranslated</option>
         </select>
         <label class="row" style="margin:0;gap:6px"><input type="checkbox" id="missing" style="width:auto" /> missing only</label>
         <span class="grow"></span>
         <button id="addkey">Add key</button>
         <button class="primary" id="mt">Machine translate</button>
       </div>
       <div id="rows"></div>
       <div class="row" style="margin-top:12px"><button id="more" class="hidden">Load more</button></div>
     </div>`;
  bindNav();

  const proj = await api(`/v1/projects/${encodeURIComponent(slug)}`);
  const langs = proj.languages;
  const base = langs.find((l) => l.is_base === 1) || langs[0];
  gridState.slug = slug;
  gridState.base = base.tag;
  gridState.cursor = null;
  gridState.q = "";
  gridState.missing = false;
  gridState.langs = langs.slice(0, 10).map((l) => l.tag);

  // language chips toggle which languages are shown (and filter server-side)
  const chips = document.getElementById("langchips");
  const renderChips = () => {
    chips.innerHTML = langs
      .map(
        (l) =>
          `<button class="chip${gridState.langs.includes(l.tag) ? "" : " off"}" data-langchip="${esc(l.tag)}">${esc(l.tag)}${l.is_base ? " (base)" : ""}</button>`,
      )
      .join("");
    chips.querySelectorAll("[data-langchip]").forEach((b) => {
      b.onclick = () => {
        const tag = b.dataset.langchip;
        if (gridState.langs.includes(tag)) {
          if (gridState.langs.length === 1) return; // keep at least one
          gridState.langs = gridState.langs.filter((t) => t !== tag);
        } else {
          if (gridState.langs.length >= 10) {
            toast("Show at most 10 languages at once", true);
            return;
          }
          gridState.langs = langs.map((l) => l.tag).filter((t) => t === tag || gridState.langs.includes(t));
        }
        renderChips();
        reloadRows();
      };
    });
  };
  renderChips();
  document.getElementById("q").oninput = debounce((e) => {
    gridState.q = e.target.value;
    reloadRows();
  }, 350);
  document.getElementById("missing").onchange = (e) => {
    gridState.missing = e.target.checked;
    reloadRows();
  };
  document.getElementById("statef").onchange = (e) => {
    gridState.state = e.target.value;
    reloadRows();
  };
  document.getElementById("more").onclick = () => loadRows(false);

  document.getElementById("addkey").onclick = () => {
    const d = openDialog(`
      <h2>Add key</h2>
      <div class="notice error hidden" id="derr"></div>
      <label>Key</label><input id="kkey" placeholder="home.start" />
      <label>Namespace</label><input id="kns" value="default" />
      <label>Base text (${esc(gridState.base)})</label><textarea id="ktext"></textarea>
      <div class="actions"><button id="cancel">Cancel</button><button class="primary" id="ok">Add</button></div>`);
    d.querySelector("#cancel").onclick = () => d.remove();
    d.querySelector("#ok").onclick = async () => {
      const key = d.querySelector("#kkey").value.trim();
      const ns = d.querySelector("#kns").value.trim() || "default";
      const text = d.querySelector("#ktext").value;
      try {
        await api(`/v1/projects/${encodeURIComponent(slug)}/keys`, {
          method: "POST",
          body: { key, namespace: ns },
        });
        if (text) {
          await api(`/v1/projects/${encodeURIComponent(slug)}/translations`, {
            method: "PUT",
            body: { namespace: ns, key, language: gridState.base, text },
          });
        }
        d.remove();
        reloadRows();
        loadStats();
      } catch (e) {
        const eb = d.querySelector("#derr");
        eb.textContent = e.message;
        eb.classList.remove("hidden");
      }
    };
  };

  document.getElementById("mt").onclick = () => {
    const targets = langs.filter((l) => l.tag !== gridState.base);
    const d = openDialog(`
      <h2>Machine translate</h2>
      <p class="muted">Fill missing translations from base language ${esc(gridState.base)} using Workers AI.</p>
      <label>Target language</label>
      <select id="mttarget">${targets.map((l) => `<option value="${esc(l.tag)}">${esc(l.tag)} — ${esc(l.name)}</option>`).join("")}</select>
      <div class="actions"><button id="cancel">Cancel</button><button class="primary" id="ok">Translate</button></div>`);
    d.querySelector("#cancel").onclick = () => d.remove();
    d.querySelector("#ok").onclick = async () => {
      const target = d.querySelector("#mttarget").value;
      const ok = d.querySelector("#ok");
      ok.disabled = true;
      ok.textContent = "Translating…";
      try {
        let total = 0;
        for (;;) {
          const res = await api(`/v1/projects/${encodeURIComponent(slug)}/translate`, {
            method: "POST",
            body: { language: target, limit: 100 },
          });
          total += res.translated;
          if (res.remaining_missing === 0 || res.translated === 0) break;
        }
        d.remove();
        toast(`${total} keys translated to ${target}`);
        reloadRows();
        loadStats();
      } catch (e) {
        d.remove();
        toast(e.message, true);
      }
    };
  };

  await loadStats();
  await reloadRows();
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

async function loadStats() {
  try {
    const res = await api(`/v1/projects/${encodeURIComponent(gridState.slug)}/stats`);
    document.getElementById("statstrip").innerHTML = `<div class="card row" style="gap:18px;flex-wrap:wrap">${res.languages
      .map(
        (l) => `
        <div style="min-width:140px">
          <div class="row" style="gap:8px"><b>${esc(l.tag)}</b>${l.is_base ? '<span class="pill ok">base</span>' : ""}<span class="muted">${l.percent}%</span></div>
          <div class="progress" style="margin-top:6px"><div style="width:${l.percent}%"></div></div>
        </div>`,
      )
      .join("")}</div>`;
  } catch {}
}

async function reloadRows() {
  gridState.cursor = null;
  document.getElementById("rows").innerHTML = "";
  await loadRows(true);
}

function langCellHtml(key, ns, lang, tr) {
  const text = tr?.text ?? "";
  const isBase = lang === gridState.base;
  const statePill = text
    ? tr.mt
      ? '<span class="pill mt">machine</span>'
      : tr.state === "reviewed"
        ? '<span class="pill ok">reviewed</span>'
        : '<span class="pill ok">translated</span>'
    : '<span class="pill missing">missing</span>';
  return `
    <div class="lrow">
      <span class="pill lt${isBase ? " base" : ""}">${esc(lang)}${isBase ? " (base)" : ""}</span>
      <textarea data-key="${esc(key)}" data-ns="${esc(ns)}" data-lang="${esc(lang)}" data-saved="${esc(text)}" rows="1" placeholder="not translated">${esc(text)}</textarea>
      <div class="lside">
        ${statePill}
        ${text && tr.state !== "reviewed" ? `<a href="#" class="muted" style="font-size:12px" data-review="approve" data-key="${esc(key)}" data-ns="${esc(ns)}" data-lang="${esc(lang)}">approve</a>` : ""}
        ${text && tr.state === "reviewed" ? `<a href="#" class="muted" style="font-size:12px" data-review="reject" data-key="${esc(key)}" data-ns="${esc(ns)}" data-lang="${esc(lang)}">unreview</a>` : ""}
      </div>
    </div>`;
}

async function loadRows(fresh) {
  const qs = new URLSearchParams({ languages: gridState.langs.join(","), limit: "100" });
  if (gridState.q) qs.set("q", gridState.q);
  if (gridState.missing) qs.set("missing", "1");
  if (gridState.state) qs.set("state", gridState.state);
  if (gridState.cursor) qs.set("cursor", gridState.cursor);
  const res = await api(`/v1/projects/${encodeURIComponent(gridState.slug)}/translations/matrix?${qs}`);
  gridState.cursor = res.next_cursor;
  document.getElementById("more").classList.toggle("hidden", !res.next_cursor);

  const rows = document.getElementById("rows");
  for (const r of res.data) {
    const div = document.createElement("div");
    div.className = "krow";
    div.innerHTML = `
      <div class="khead row" style="gap:8px">
        <span class="mono">${esc(r.key)}</span>
        ${r.namespace !== "default" ? `<span class="pill">${esc(r.namespace)}</span>` : ""}
        ${r.description ? `<span class="muted" style="font-size:12px">${esc(r.description)}</span>` : ""}
        <span class="grow"></span>
        <a href="#" class="muted" style="font-size:12px" data-shots="${esc(r.key)}" data-ns="${esc(r.namespace)}">shots</a>
      </div>
      ${[...gridState.langs]
        .sort((a, b) => (a === gridState.base ? -1 : b === gridState.base ? 1 : 0))
        .map((lang) => langCellHtml(r.key, r.namespace, lang, r.translations[lang]))
        .join("")}`;
    // textarea innerHTML drops a leading newline (HTML parsing rule); assign
    // values programmatically so leading newlines survive intact
    div.querySelectorAll("textarea").forEach((ta) => {
      ta.value = ta.dataset.saved;
    });
    rows.appendChild(div);
  }
}

// review workflow (event delegation on the grid)
document.addEventListener("click", async (e) => {
  const rev = e.target.closest?.("[data-review]");
  if (rev) {
    e.preventDefault();
    try {
      await api(`/v1/projects/${encodeURIComponent(gridState.slug)}/translations/review`, {
        method: "POST",
        body: {
          key: rev.dataset.key,
          namespace: rev.dataset.ns || "default",
          language: rev.dataset.lang,
          action: rev.dataset.review,
        },
      });
      reloadRows();
      loadStats();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }
  const shotsLink = e.target.closest?.("[data-shots]");
  if (shotsLink) {
    e.preventDefault();
    openShotsDialog(shotsLink.dataset.shots, shotsLink.dataset.ns || "default");
  }
});

async function openShotsDialog(key, namespace) {
  const slug = gridState.slug;
  const d = openDialog(`
    <h2>Screenshots — <span class="mono">${esc(key)}</span></h2>
    <div id="shotlist" class="muted">Loading…</div>
    <div class="row" style="margin-top:14px">
      <input type="file" id="shotfile" accept="image/png,image/jpeg,image/webp,image/gif" />
      <button class="primary" id="shotup">Upload</button>
    </div>
    <div class="actions"><button id="cancel">Close</button></div>`);
  d.querySelector("#cancel").onclick = () => d.remove();

  async function reload() {
    const list = d.querySelector("#shotlist");
    try {
      const res = await api(
        `/v1/projects/${encodeURIComponent(slug)}/keys/${encodeURIComponent(key)}/screenshots?namespace=${encodeURIComponent(namespace)}`,
      );
      if (res.data.length === 0) {
        list.innerHTML = `<span class="muted">No screenshots yet. Translators use these for context.</span>`;
        return;
      }
      list.innerHTML = "";
      for (const s of res.data) {
        const item = document.createElement("div");
        item.className = "row";
        item.style.marginTop = "10px";
        const imgUrl = await apiBlobUrl(
          `/v1/projects/${encodeURIComponent(slug)}/screenshots/${encodeURIComponent(s.id)}`,
        );
        item.innerHTML = `
          <img src="${imgUrl}" style="max-width:220px;max-height:140px;border-radius:8px" />
          <div class="grow"><div>${esc(s.filename)}</div><div class="muted" style="font-size:12px">${s.size} bytes — ${esc(s.created_at)}</div></div>
          <button class="danger" data-del="${esc(s.id)}">Delete</button>`;
        item.querySelector("[data-del]").onclick = async () => {
          try {
            await api(`/v1/projects/${encodeURIComponent(slug)}/screenshots/${encodeURIComponent(s.id)}`, { method: "DELETE" });
            reload();
          } catch (err) {
            toast(err.message, true);
          }
        };
        list.appendChild(item);
      }
    } catch (err) {
      list.innerHTML = `<div class="notice error">${esc(err.message)}</div>`;
    }
  }
  await reload();

  d.querySelector("#shotup").onclick = async () => {
    const file = d.querySelector("#shotfile").files[0];
    if (!file) return toast("Choose an image first", true);
    try {
      const bytes = await file.arrayBuffer();
      await apiUpload(
        `/v1/projects/${encodeURIComponent(slug)}/keys/${encodeURIComponent(key)}/screenshots?namespace=${encodeURIComponent(namespace)}&filename=${encodeURIComponent(file.name)}`,
        bytes,
        file.type,
      );
      toast(`Screenshot added to ${key}`);
      reload();
    } catch (err) {
      toast(err.message, true);
    }
  };
}

document.addEventListener("focusout", async (e) => {
  if (e.target.tagName !== "TEXTAREA" || !e.target.dataset.key) return;
  const ta = e.target;
  if (ta.dataset.saved === ta.value) return;
  ta.dataset.saved = ta.value;
  try {
    await api(`/v1/projects/${encodeURIComponent(gridState.slug)}/translations`, {
      method: "PUT",
      body: {
        namespace: ta.dataset.ns || "default",
        key: ta.dataset.key,
        language: ta.dataset.lang,
        text: ta.value,
      },
    });
    // rebuild the language line's side cell: pill plus approve link (a fresh
    // save means the text changed, so the state resets to translated)
    const side = ta.closest(".lrow")?.querySelector(".lside");
    if (side) {
      side.innerHTML = `
        ${ta.value ? '<span class="pill ok">translated</span>' : '<span class="pill missing">missing</span>'}
        ${ta.value ? `<a href="#" class="muted" style="font-size:12px" data-review="approve" data-key="${esc(ta.dataset.key)}" data-ns="${esc(ta.dataset.ns)}" data-lang="${esc(ta.dataset.lang)}">approve</a>` : ""}`;
    }
    loadStats();
    toast(`Saved ${ta.dataset.key}`);
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- languages ----------

async function viewLanguages(slug) {
  app.innerHTML =
    nav(slug) +
    tabs(slug, "/languages") +
    `<div class="row"><h2 class="grow">Languages</h2><button class="primary" id="add">Add language</button></div><div class="card"><table><tbody id="rows"></tbody></table></div>`;
  bindNav();
  const rows = document.getElementById("rows");
  const res = await api(`/v1/projects/${encodeURIComponent(slug)}/languages`);
  rows.innerHTML = res.data
    .map(
      (l) => `<tr>
        <td><b>${esc(l.tag)}</b></td>
        <td>${esc(l.name)}</td>
        <td>${l.is_base ? '<span class="pill ok">base</span>' : ""}</td>
        <td style="text-align:right">
          ${l.is_base ? "" : `<button data-del="${esc(l.tag)}" class="danger">Delete</button> <button data-base="${esc(l.tag)}">Make base</button>`}
        </td>
      </tr>`,
    )
    .join("");
  rows.querySelectorAll("[data-del]").forEach((b) => {
    b.onclick = () => {
      const tag = b.dataset.del;
      const d = openDialog(`
        <h2>Delete ${esc(tag)}?</h2>
        <p class="muted">All translations in this language will be removed.</p>
        <div class="actions"><button id="cancel">Cancel</button><button class="primary danger" id="ok" style="color:#fff;background:var(--danger)">Delete</button></div>`);
      d.querySelector("#cancel").onclick = () => d.remove();
      d.querySelector("#ok").onclick = async () => {
        try {
          await api(`/v1/projects/${encodeURIComponent(slug)}/languages/${encodeURIComponent(tag)}`, { method: "DELETE" });
          d.remove();
          viewLanguages(slug);
        } catch (e) {
          d.remove();
          toast(e.message, true);
        }
      };
    };
  });
  rows.querySelectorAll("[data-base]").forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/v1/projects/${encodeURIComponent(slug)}/languages/${encodeURIComponent(b.dataset.base)}`, {
          method: "PATCH",
          body: { is_base: true },
        });
        viewLanguages(slug);
      } catch (e) {
        toast(e.message, true);
      }
    };
  });
  document.getElementById("add").onclick = () => {
    const d = openDialog(`
      <h2>Add language</h2>
      <div class="notice error hidden" id="derr"></div>
      <label>Tag</label><input id="ltag" placeholder="vi, ja, zh-Hans" />
      <label>Name</label><input id="lname" placeholder="Tiếng Việt" />
      <div class="actions"><button id="cancel">Cancel</button><button class="primary" id="ok">Add</button></div>`);
    d.querySelector("#cancel").onclick = () => d.remove();
    d.querySelector("#ok").onclick = async () => {
      const tag = d.querySelector("#ltag").value.trim();
      const name = d.querySelector("#lname").value.trim() || tag;
      try {
        await api(`/v1/projects/${encodeURIComponent(slug)}/languages`, {
          method: "POST",
          body: { tag, name },
        });
        d.remove();
        viewLanguages(slug);
      } catch (e) {
        const eb = d.querySelector("#derr");
        eb.textContent = e.message;
        eb.classList.remove("hidden");
      }
    };
  };
}

// ---------- import / export ----------

async function viewIo(slug) {
  app.innerHTML =
    nav(slug) +
    tabs(slug, "/io") +
    `<div class="card">
       <h2>Export</h2>
       <div class="row">
         <select id="exlang"></select>
         <select id="exfmt"><option value="json">json (nested)</option><option value="flat-json">flat-json</option><option value="csv">csv</option><option value="po">po</option><option value="xliff">xliff</option></select>
         <button class="primary" id="exgo">Download</button>
       </div>
     </div>
     <div class="card">
       <h2>Import</h2>
       <div class="notice error hidden" id="imerr"></div>
       <div class="notice hidden" id="imok"></div>
       <label>File (.json nested / .csv / .po / .xlf)</label>
       <input type="file" id="imfile" />
       <div class="row" style="margin-top:12px">
         <select id="imlang"></select>
         <input id="imns" value="default" style="width:140px" placeholder="namespace" />
         <button class="primary" id="imgo">Import</button>
       </div>
     </div>`;
  bindNav();

  const langsRes = await api(`/v1/projects/${encodeURIComponent(slug)}/languages`);
  const opts = langsRes.data.map((l) => `<option value="${esc(l.tag)}">${esc(l.tag)}</option>`).join("");
  document.getElementById("exlang").innerHTML = opts;
  document.getElementById("imlang").innerHTML = opts;

  document.getElementById("exgo").onclick = async () => {
    const lang = document.getElementById("exlang").value;
    const fmt = document.getElementById("exfmt").value;
    try {
      const text = await apiText(
        `/v1/projects/${encodeURIComponent(slug)}/export?language=${encodeURIComponent(lang)}&format=${fmt}&download=1`,
      );
      const ext = fmt === "json" || fmt === "flat-json" ? "json" : fmt === "xliff" ? "xlf" : fmt;
      const blob = new Blob([text], { type: "application/octet-stream" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${slug}-${lang}.${ext}`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      toast(e.message, true);
    }
  };

  document.getElementById("imgo").onclick = async () => {
    const file = document.getElementById("imfile").files[0];
    const imerr = document.getElementById("imerr");
    const imok = document.getElementById("imok");
    imerr.classList.add("hidden");
    imok.classList.add("hidden");
    if (!file) {
      imerr.textContent = "Choose a file first";
      imerr.classList.remove("hidden");
      return;
    }
    const lang = document.getElementById("imlang").value;
    const ns = document.getElementById("imns").value.trim() || "default";
    const content = await file.text();
    let format = "json";
    let data = content;
    if (file.name.endsWith(".csv")) format = "csv";
    else if (file.name.endsWith(".po")) format = "po";
    else if (file.name.endsWith(".xlf") || file.name.endsWith(".xliff")) format = "xliff";
    else {
      try {
        data = JSON.parse(content);
      } catch {
        imerr.textContent = "File is not valid JSON/CSV/PO";
        imerr.classList.remove("hidden");
        return;
      }
    }
    try {
      const res = await api(`/v1/projects/${encodeURIComponent(slug)}/import`, {
        method: "POST",
        body: { language: lang, namespace: ns, format, data },
      });
      imok.textContent = `${res.total_entries} entries: ${res.created_keys} new keys, ${res.inserted} inserted, ${res.updated} updated, ${res.unchanged} unchanged`;
      imok.classList.remove("hidden");
    } catch (e) {
      imerr.textContent = e.message;
      imerr.classList.remove("hidden");
    }
  };
}

// ---------- settings (api keys, danger zone) ----------

async function viewSettings(slug) {
  app.innerHTML =
    nav(slug) +
    tabs(slug, "/settings") +
    `<div class="card">
       <div class="row"><h2 class="grow">API keys</h2><button class="primary" id="addkey">New key</button></div>
       <p class="muted">Used by the CLI and SDKs. Shown once at creation.</p>
       <table><thead><tr><th>Name</th><th>Scopes</th><th>Last used</th><th></th></tr></thead><tbody id="rows"></tbody></table>
     </div>
     <div class="card">
       <div class="row"><h2 class="grow">Webhooks</h2><button class="primary" id="addwh">New webhook</button></div>
       <p class="muted">POST JSON signed with HMAC-SHA256 (x-locodeck-signature) on key/translation/import/translate events.</p>
       <table><thead><tr><th>URL</th><th>Events</th><th>Active</th><th></th></tr></thead><tbody id="whrows"></tbody></table>
     </div>
     <div class="card">
       <h2>Danger zone</h2>
       <button class="danger" id="delproj">Delete project</button>
     </div>`;
  bindNav();

  async function reloadKeys() {
    const res = await api(`/v1/projects/${encodeURIComponent(slug)}/api-keys`);
    document.getElementById("rows").innerHTML = res.data
      .map(
        (k) => `<tr>
          <td>${esc(k.name)}</td>
          <td><span class="pill">${esc(k.scopes)}</span></td>
          <td class="muted">${esc(k.last_used_at || "never")}</td>
          <td style="text-align:right"><button class="danger" data-del="${esc(k.id)}">Revoke</button></td>
        </tr>`,
      )
      .join("");
    document.querySelectorAll("[data-del]").forEach((b) => {
      b.onclick = async () => {
        await api(`/v1/projects/${encodeURIComponent(slug)}/api-keys/${encodeURIComponent(b.dataset.del)}`, {
          method: "DELETE",
        });
        reloadKeys();
      };
    });
  }
  await reloadKeys();

  document.getElementById("addkey").onclick = () => {
    const d = openDialog(`
      <h2>New API key</h2>
      <div class="notice error hidden" id="derr"></div>
      <label>Name</label><input id="kname" placeholder="ci-agent" />
      <label>Scopes</label>
      <div class="row" style="gap:16px">
        <label class="row" style="margin:0;gap:6px"><input type="checkbox" id="sread" checked style="width:auto" /> read</label>
        <label class="row" style="margin:0;gap:6px"><input type="checkbox" id="swrite" checked style="width:auto" /> write</label>
        <label class="row" style="margin:0;gap:6px"><input type="checkbox" id="stranslate" checked style="width:auto" /> translate</label>
      </div>
      <div class="actions"><button id="cancel">Cancel</button><button class="primary" id="ok">Create</button></div>`);
    d.querySelector("#cancel").onclick = () => d.remove();
    d.querySelector("#ok").onclick = async () => {
      const scopes = [];
      if (d.querySelector("#sread").checked) scopes.push("read");
      if (d.querySelector("#swrite").checked) scopes.push("write");
      if (d.querySelector("#stranslate").checked) scopes.push("translate");
      try {
        const res = await api(`/v1/projects/${encodeURIComponent(slug)}/api-keys`, {
          method: "POST",
          body: { name: d.querySelector("#kname").value.trim() || "key", scopes: scopes.join(",") },
        });
        d.remove();
        const kd = openDialog(`
          <h2>Key created</h2>
          <p class="muted">Copy it now — it will not be shown again.</p>
          <div class="notice mono" style="user-select:all">${esc(res.key)}</div>
          <div class="actions"><button class="primary" id="ok">Done</button></div>`);
        kd.querySelector("#ok").onclick = () => kd.remove();
        reloadKeys();
      } catch (e) {
        const eb = d.querySelector("#derr");
        eb.textContent = e.message;
        eb.classList.remove("hidden");
      }
    };
  };

  async function reloadWebhooks() {
    const res = await api(`/v1/projects/${encodeURIComponent(slug)}/webhooks`);
    document.getElementById("whrows").innerHTML = res.data
      .map(
        (w) => `<tr>
          <td class="mono" style="word-break:break-all">${esc(w.url)}</td>
          <td><span class="pill">${esc(w.events)}</span></td>
          <td>${w.active ? '<span class="pill ok">on</span>' : '<span class="pill">off</span>'}</td>
          <td style="text-align:right">
            <button data-test="${esc(w.id)}">Test</button>
            <button data-deliv="${esc(w.id)}">Deliveries</button>
            <button class="danger" data-whdel="${esc(w.id)}">Delete</button>
          </td>
        </tr>`,
      )
      .join("");
    document.querySelectorAll("[data-test]").forEach((b) => {
      b.onclick = async () => {
        try {
          const r = await api(`/v1/projects/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(b.dataset.test)}/test`, { method: "POST" });
          toast(r.ok ? `Delivered: HTTP ${r.status}` : `Failed: ${r.error}`, !r.ok);
        } catch (e) {
          toast(e.message, true);
        }
      };
    });
    document.querySelectorAll("[data-deliv]").forEach((b) => {
      b.onclick = async () => {
        const res = await api(`/v1/projects/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(b.dataset.deliv)}/deliveries`);
        const d = openDialog(`
          <h2>Recent deliveries</h2>
          <div>${res.data.length === 0 ? '<span class="muted">None yet.</span>' : ""}</div>
          <table><tbody>${res.data
            .map(
              (x) => `<tr><td>${esc(x.event)}</td><td>${x.status ?? "—"}</td><td class="muted">${esc(x.error || "")}</td><td class="muted">${esc(x.created_at)}</td></tr>`,
            )
            .join("")}</tbody></table>
          <div class="actions"><button class="primary" id="ok">Close</button></div>`);
        d.querySelector("#ok").onclick = () => d.remove();
      };
    });
    document.querySelectorAll("[data-whdel]").forEach((b) => {
      b.onclick = async () => {
        await api(`/v1/projects/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(b.dataset.whdel)}`, { method: "DELETE" });
        reloadWebhooks();
      };
    });
  }
  await reloadWebhooks();

  document.getElementById("addwh").onclick = () => {
    const d = openDialog(`
      <h2>New webhook</h2>
      <div class="notice error hidden" id="derr"></div>
      <label>URL</label><input id="whurl" placeholder="https://example.com/hook" />
      <label>Events</label>
      <div class="row" style="gap:12px;flex-wrap:wrap">
        ${["key.created", "key.updated", "key.deleted", "translation.updated", "import.completed", "translate.completed"]
          .map((ev) => `<label class="row" style="margin:0;gap:6px"><input type="checkbox" data-ev="${ev}" checked style="width:auto" /> ${ev}</label>`)
          .join("")}
      </div>
      <div class="actions"><button id="cancel">Cancel</button><button class="primary" id="ok">Create</button></div>`);
    d.querySelector("#cancel").onclick = () => d.remove();
    d.querySelector("#ok").onclick = async () => {
      const events = [...d.querySelectorAll("[data-ev]:checked")].map((x) => x.dataset.ev);
      try {
        const res = await api(`/v1/projects/${encodeURIComponent(slug)}/webhooks`, {
          method: "POST",
          body: { url: d.querySelector("#whurl").value.trim(), events },
        });
        d.remove();
        const kd = openDialog(`
          <h2>Webhook created</h2>
          <p class="muted">Signing secret — copy it now, it will not be shown again.</p>
          <div class="notice mono" style="user-select:all">${esc(res.secret)}</div>
          <div class="actions"><button class="primary" id="ok">Done</button></div>`);
        kd.querySelector("#ok").onclick = () => kd.remove();
        reloadWebhooks();
      } catch (e) {
        const eb = d.querySelector("#derr");
        eb.textContent = e.message;
        eb.classList.remove("hidden");
      }
    };
  };

  document.getElementById("delproj").onclick = () => {
    const d = openDialog(`
      <h2>Delete project?</h2>
      <p class="muted">This removes all keys, translations and history. It cannot be undone.</p>
      <div class="actions"><button id="cancel">Cancel</button><button id="ok" style="color:#fff;background:var(--danger)">Delete forever</button></div>`);
    d.querySelector("#cancel").onclick = () => d.remove();
    d.querySelector("#ok").onclick = async () => {
      try {
        await api(`/v1/projects/${encodeURIComponent(slug)}`, { method: "DELETE" });
        d.remove();
        location.hash = "#/projects";
      } catch (e) {
        d.remove();
        toast(e.message, true);
      }
    };
  };
}

// ---------- router ----------

async function route() {
  const hash = location.hash || "#/projects";
  const m = hash.match(/^#\/p\/([^/]+)(\/.*)?$/);
  try {
    if (hash === "#/login") return viewLogin();
    if (!getToken()) return (location.hash = "#/login");
    if (m) {
      const slug = decodeURIComponent(m[1]);
      const sub = m[2] || "";
      if (sub === "/languages") return viewLanguages(slug);
      if (sub === "/io") return viewIo(slug);
      if (sub === "/settings") return viewSettings(slug);
      return viewTranslations(slug);
    }
    return viewProjects();
  } catch (e) {
    if (e.status === 401) {
      setToken("");
      location.hash = "#/login";
      return;
    }
    app.innerHTML = nav("") + `<div class="notice error">${esc(e.message)}</div>`;
    bindNav();
  }
}

window.addEventListener("hashchange", route);
route();

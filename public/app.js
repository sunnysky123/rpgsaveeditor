// RPG Save Editor — client app. All editing is local; nothing is uploaded.
'use strict';

(function () {
  const E = window.RpgSaveEngines;
  const $ = (id) => document.getElementById(id);

  const state = {
    fileName: null,
    origName: null,
    wrap: null,
    format: null,
    editor: null,
    loaded: null, // the `loaded` object from E.load()
    dirty: false,
  };

  // ---------- helpers ----------

  function msg(text, kind) {
    const area = $('msgArea');
    area.innerHTML = '';
    if (!text) return;
    const div = document.createElement('div');
    div.className = 'msg ' + (kind || 'info');
    div.textContent = text;
    area.appendChild(div);
  }

  function fmtSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }

  function markDirty() { state.dirty = true; }

  function readArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error('无法读取文件'));
      r.readAsArrayBuffer(file);
    });
  }

  // ---------- upload ----------

  function setupUpload() {
    const dz = $('dropzone');
    const input = $('fileInput');
    dz.addEventListener('click', () => input.click());
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('over');
      const f = e.dataTransfer.files[0];
      if (f) handleFile(f);
    });
    input.addEventListener('change', () => {
      if (input.files[0]) handleFile(input.files[0]);
    });
    $('btnReupload').addEventListener('click', () => {
      $('editorArea').classList.add('hidden');
      $('uploadArea').classList.remove('hidden');
      state.loaded = null;
      msg('');
    });
  }

  async function handleFile(file) {
    msg('正在解析 ' + file.name + ' …');
    try {
      const ab = await readArrayBuffer(file);
      const buf = Buffer.from(ab);
      const result = E.load(buf, file.name);
      state.fileName = file.name;
      state.origName = file.name;
      state.format = result.format;
      state.editor = result.editor;
      state.loaded = result.loaded;
      state.wrap = result.wrap || null;
      state.dirty = false;

      $('uploadArea').classList.add('hidden');
      $('editorArea').classList.remove('hidden');
      $('fileName').textContent = file.name;
      $('fileFormat').textContent = result.format;
      $('fileSize').textContent = fmtSize(file.size);
      msg('解析成功！识别为 ' + result.format + '。修改后点击「下载」保存。', 'info');

      buildEditor();
    } catch (e) {
      console.error(e);
      msg('解析失败：' + e.message + (e && e.message.includes('marshal data too short') ? '（文件可能不完整）' : ''), 'err');
    }
  }

  // ---------- download ----------

  function setupDownload() {
    $('btnDownload').addEventListener('click', () => {
      if (!state.loaded) return;
      try {
        const out = E.save(state.loaded, state.wrap);
        const blob = new Blob([out], { type: 'application/octet-stream' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = suggestName();
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        state.dirty = false;
        msg('已生成修改后的存档（' + fmtSize(out.length) + '）。请用它替换原文件，并提前备份！', 'info');
      } catch (e) {
        console.error(e);
        msg('保存失败：' + e.message, 'err');
      }
    });
  }

  function suggestName() {
    let n = state.origName || 'save.edited';
    const dot = n.lastIndexOf('.');
    if (dot > 0) {
      n = n.slice(0, dot) + '.edited' + n.slice(dot);
    } else {
      n += '.edited';
    }
    return n;
  }

  // ---------- editors ----------

  function buildEditor() {
    hideAllPanels();
    if (state.editor === 'tree' || state.editor === 'json') {
      buildQuickEdit();
      buildItems();
      buildSwitches();
    }
    if (state.editor === 'renpy') {
      buildRenpyVars();
    }
    buildTree();
  }

  function hideAllPanels() {
    for (const id of ['quickPanel', 'itemsPanel', 'swPanel', 'renpyPanel']) {
      $(id).classList.add('hidden');
    }
  }

  // ---- quick edit (gold / party levels) ----

  function buildQuickEdit() {
    const tree = state.loaded.tree;
    const body = $('quickBody');
    body.innerHTML = '';
    const gold = E.rpgmaker.getGold(tree);
    const steps = E.rpgmaker.getSteps(tree);
    if (gold === null && steps === null) {
      const partyIds = E.rpgmaker.getPartyActorIds(tree);
      if (!partyIds) return;
    }
    $('quickPanel').classList.remove('hidden');

    if (gold !== null) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = '<label>💰 金钱</label>';
      const input = document.createElement('input');
      input.type = 'number';
      input.value = gold;
      input.min = 0;
      input.max = 999999999;
      input.addEventListener('change', () => {
        E.rpgmaker.setGold(tree, Math.max(0, Math.floor(Number(input.value) || 0)));
        markDirty();
        refreshTree();
      });
      row.appendChild(input);
      body.appendChild(row);
    }

    // actors in party (marshal saves)
    const partyIds = E.rpgmaker.getPartyActorIds(tree);
    if (partyIds) {
      for (const id of partyIds) {
        const actor = E.rpgmaker.getActor(tree, id);
        if (!actor) continue;
        const lvl = actor.ivars['@level'];
        const hp = actor.ivars['@hp'];
        const mp = actor.ivars['@mp'];
        if (typeof lvl === 'number') {
          const row = document.createElement('div');
          row.className = 'row';
          row.innerHTML = '<label>👤 角色' + id + ' 等级</label>';
          const input = document.createElement('input');
          input.type = 'number';
          input.value = lvl;
          input.min = 1; input.max = 99;
          input.addEventListener('change', () => {
            actor.ivars['@level'] = Math.max(1, Math.min(99, Math.floor(Number(input.value) || 1)));
            markDirty();
            refreshTree();
          });
          row.appendChild(input);
          body.appendChild(row);
        }
        for (const [key, label] of [['@hp', '❤ HP'], ['@mp', '💙 MP']]) {
          const v = actor.ivars[key];
          if (typeof v === 'number') {
            const row = document.createElement('div');
            row.className = 'row';
            row.innerHTML = '<label>' + label + '</label>';
            const input = document.createElement('input');
            input.type = 'number';
            input.value = v;
            input.addEventListener('change', () => {
              actor.ivars[key] = Math.floor(Number(input.value) || 0);
              markDirty();
              refreshTree();
            });
            row.appendChild(input);
            body.appendChild(row);
          }
        }
      }
    }

    // MV/MZ JSON quick paths
    if (state.editor === 'json' && tree && typeof tree === 'object') {
      addJsonQuick(body, tree, ['gold', 'money', 'Gold'], '💰 金钱');
    }
  }

  function addJsonQuick(body, tree, keys, label) {
    for (const k of keys) {
      if (typeof tree[k] === 'number') {
        const row = document.createElement('div');
        row.className = 'row';
        row.innerHTML = '<label>' + label + '</label>';
        const input = document.createElement('input');
        input.type = 'number';
        input.value = tree[k];
        input.addEventListener('change', () => {
          tree[k] = Math.floor(Number(input.value) || 0);
          markDirty();
          refreshTree();
        });
        row.appendChild(input);
        body.appendChild(row);
        $('quickPanel').classList.remove('hidden');
        return;
      }
    }
  }

  // ---- items (marshal) ----

  function buildItems() {
    const tree = state.loaded.tree;
    const items = E.rpgmaker.getItems(tree);
    const body = $('itemsBody');
    body.innerHTML = '';
    if (!items) return;
    $('itemsPanel').classList.remove('hidden');

    const table = document.createElement('table');
    table.innerHTML = '<tr><th>ID</th><th>数量</th><th></th></tr>';
    const ids = Object.keys(items).map(Number).sort((a, b) => a - b);
    for (const id of ids) {
      const tr = document.createElement('tr');
      const tdId = document.createElement('td');
      tdId.textContent = id;
      const tdCount = document.createElement('td');
      const input = document.createElement('input');
      input.type = 'number';
      input.value = items[id];
      input.min = 0;
      input.addEventListener('change', () => {
        E.rpgmaker.setItemCount(tree, id, Math.max(0, Math.floor(Number(input.value) || 0)));
        markDirty();
        if (Number(input.value) <= 0) tr.remove();
      });      tdCount.appendChild(input);
      const tdDel = document.createElement('td');
      const del = document.createElement('button');
      del.className = 'danger';
      del.textContent = '✕';
      del.addEventListener('click', () => {
        E.rpgmaker.setItemCount(tree, id, 0);
        tr.remove();
        markDirty();
      });
      tdDel.appendChild(del);
      tr.append(tdId, tdCount, tdDel);
      table.appendChild(tr);
    }
    body.appendChild(table);

    // add new
    const addRow = document.createElement('div');
    addRow.className = 'row addrow';
    addRow.style.cssText = 'display:flex; gap:6px; margin-top:8px;';
    const idIn = document.createElement('input');
    idIn.className = 'newid';
    idIn.type = 'number';
    idIn.placeholder = 'ID';
    const cntIn = document.createElement('input');
    cntIn.className = 'newcount';
    cntIn.type = 'number';
    cntIn.placeholder = '数量';
    const addBtn = document.createElement('button');
    addBtn.className = 'ghost';
    addBtn.textContent = '+ 添加';
    addBtn.addEventListener('click', () => {
      const id = Math.floor(Number(idIn.value));
      const cnt = Math.floor(Number(cntIn.value));
      if (!id || !cnt) { msg('请输入有效的 ID 和数量', 'warn'); return; }
      E.rpgmaker.setItemCount(tree, id, cnt);
      markDirty();
      buildItems();
    });
    addRow.append(idIn, cntIn, addBtn);
    body.appendChild(addRow);
  }

  // ---- switches/variables (marshal) ----

  function buildSwitches() {
    const tree = state.loaded.tree;
    const sw = E.rpgmaker.getSwitches(tree);
    const vars = E.rpgmaker.getVariables(tree);
    const body = $('swBody');
    body.innerHTML = '';
    if (!sw && !vars) return;
    $('swPanel').classList.remove('hidden');

    if (sw) {
      const h = document.createElement('div');
      h.textContent = '开关';
      h.style.cssText = 'color:var(--muted); font-size:12px; margin-bottom:4px;';
      body.appendChild(h);
      const grid = document.createElement('div');
      grid.className = 'grid';
      for (let i = 1; i < sw.length; i++) {
        if (sw[i] === null || sw[i] === undefined) continue;
        const div = document.createElement('div');
        div.className = 'sw';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!sw[i];
        cb.addEventListener('change', () => { sw[i] = cb.checked; markDirty(); });
        const label = document.createElement('span');
        label.textContent = '开关 ' + i;
        div.append(cb, label);
        grid.appendChild(div);
      }
      body.appendChild(grid);
    }

    if (vars) {
      const h = document.createElement('div');
      h.textContent = '变量';
      h.style.cssText = 'color:var(--muted); font-size:12px; margin:10px 0 4px;';
      body.appendChild(h);
      const grid = document.createElement('div');
      grid.className = 'grid';
      for (let i = 1; i < vars.length; i++) {
        if (vars[i] === null || vars[i] === undefined) continue;
        const div = document.createElement('div');
        div.className = 'sw';
        const num = document.createElement('input');
        num.type = 'number';
        num.value = vars[i];
        num.style.width = '70px';
        num.addEventListener('change', () => {
          vars[i] = Math.floor(Number(num.value) || 0);
          markDirty();
        });
        const label = document.createElement('span');
        label.textContent = '变量 ' + i;
        div.append(num, label);
        grid.appendChild(div);
      }
      body.appendChild(grid);
    }
  }

  // ---- renpy variables ----

  function buildRenpyVars() {
    const body = $('renpyBody');
    body.innerHTML = '';
    const roots = E.pickle.getRootDict(state.loaded.tree);
    if (!roots) {
      body.textContent = '未找到变量根表（存档结构可能不同）';
      return;
    }
    $('renpyPanel').classList.remove('hidden');
    // Only scalar values; containers are edited in the tree.
    for (const [k, v] of roots.entries) {
      if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
        const row = document.createElement('div');
        row.className = 'row';
        const lab = document.createElement('label');
        lab.textContent = k;
        const input = document.createElement('input');
        if (typeof v === 'boolean') {
          input.type = 'checkbox';
          input.checked = v;
          input.addEventListener('change', () => { setRenpyVar(roots, k, input.checked); });
        } else {
          input.value = v;
          input.addEventListener('change', () => {
            let nv = input.value;
            if (typeof v === 'number') nv = Number(nv);
            setRenpyVar(roots, k, nv);
          });
        }
        row.append(lab, input);
        body.appendChild(row);
      }
    }
  }

  function setRenpyVar(roots, k, v) {
    const entry = roots.entries.find((e) => e[0] === k);
    if (entry) entry[1] = v;
    markDirty();
  }

  // ---- tree browser ----

  let treeFilter = '';

  function buildTree() {
    const body = $('treeBody');
    body.innerHTML = '';
    const root = renderNode(state.loaded.tree, '(root)');
    body.appendChild(root);
  }

  function refreshTree() {
    // cheap: rebuild — but preserve focus context is not needed since
    // rebuild happens after the edit commits.
    buildTree();
  }

  // ---------- tree inline editing ----------

  // Builds an { get, set } pair that reads/writes the value inside its real
  // container. parentContainer is { kind, data }:
  //   - 'pairs': data is an array of live [key, value] pairs (hash / dict
  //     entries / renpy stores) — `entry` is the matching pair, mutated in place.
  //   - 'array': data is a plain array; write by numeric index from `key`.
  //   - 'object': data is a live object (ivars map or JSON node); write by key.
  function accessorFor(parentContainer, entry, key, value) {
    if (!parentContainer) return null;
    const data = parentContainer.data;
    if (parentContainer.kind === 'pairs') {
      const pair = entry && Array.isArray(entry) ? entry : null;
      if (pair) {
        return {
          get: () => pair[1],
          set: (nv) => { pair[1] = nv; },
        };
      }
      // pair not located (shouldn't happen) — fall through
      return null;
    }
    if (parentContainer.kind === 'array') {
      const idx = Number(key);
      if (Number.isInteger(idx) && idx >= 0 && idx < data.length) {
        return {
          get: () => data[idx],
          set: (nv) => { data[idx] = nv; },
        };
      }
      return null;
    }
    if (parentContainer.kind === 'object') {
      const origKey = findOrigKey(data, key, value);
      if (origKey !== undefined) {
        return {
          get: () => data[origKey],
          set: (nv) => { data[origKey] = nv; },
        };
      }
    }
    return null;
  }

  function findOrigKey(obj, k, value) {
    if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] === value) return k;
    // filtered display key is stringified; find original (symbol?) key
    for (const ok of Reflect.ownKeys(obj)) {
      if (String(ok) === String(k) && obj[ok] === value) return ok;
    }
    return undefined;
  }

  function attachTreeEditor(row, valSpan, access, opts) {
    if (!access) return;
    valSpan.title = '点击编辑';
    valSpan.style.cursor = 'text';
    valSpan.addEventListener('click', (e) => {
      if (row.querySelector('input.edit')) return; // already editing this row
      e.stopPropagation();
      const isNum = opts.kind === 'num';
      const isBool = opts.kind === 'bool';
      const input = document.createElement('input');
      input.className = 'edit';
      if (isNum) {
        input.type = 'number';
        input.step = 'any';
        input.value = String(opts.raw);
      } else if (isBool) {
        input.type = 'checkbox';
        input.checked = !!opts.raw;
      } else {
        input.type = 'text';
        input.value = String(opts.raw);
      }
      valSpan.replaceWith(input);
      if (isBool) {
        input.focus();
        input.addEventListener('change', () => {
          access.set(input.checked);
          markDirty();
          refreshTree();
        });
        return;
      }
      input.focus();
      if (typeof input.select === 'function' && !isNum) input.select();

      const commit = () => {
        let nv;
        if (isNum) {
          nv = Number(input.value);
          if (!Number.isFinite(nv)) {
            msg('请输入有效的数字', 'warn');
            input.focus();
            return;
          }
          if (opts.integer) nv = Math.floor(nv);
        } else {
          nv = input.value;
        }
        access.set(nv);
        markDirty();
        refreshTree();
      };
      input.addEventListener('change', commit);
      input.addEventListener('blur', () => {
        // change fires before blur; if commit didn't run (invalid value),
        // restore the original display.
        if (document.body.contains(input)) input.replaceWith(valSpan);
      });
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); input.dispatchEvent(new Event('change')); }
        else if (ev.key === 'Escape') { input.replaceWith(valSpan); }
      });
    });
  }

  function renderNode(value, key, depth, parentContainer, entry) {
    depth = depth || 0;
    const container = document.createElement('div');
    container.className = 'treenode';

    const row = document.createElement('div');
    row.className = 'row';

    // Accessor that writes this node's value back into the data model.
    const access = accessorFor(parentContainer, entry, key, value);
    let kidData = null; // live container for children: array / hash pairs / dict entries / ivars object / plain object

    // determine type and children
    if (value === null) {
      row.innerHTML = keyHtml(key) + '<span class="val nil">nil</span>';
    } else if (typeof value === 'boolean') {
      row.innerHTML = keyHtml(key) + '<span class="val bool" data-editable="bool">' + value + '</span>';
      attachTreeEditor(row, row.querySelector('.val'), access, { kind: 'bool', raw: value });
    } else if (typeof value === 'number') {
      row.innerHTML = keyHtml(key) + '<span class="val num" data-editable="1">' + value + '</span>';
      attachTreeEditor(row, row.querySelector('.val'), access, { kind: 'num', raw: value, integer: Number.isInteger(value) });
    } else if (typeof value === 'bigint') {
      row.innerHTML = keyHtml(key) + '<span class="val num">' + value + 'n</span>';
    } else if (typeof value === 'string') {
      row.innerHTML = keyHtml(key) + '<span class="val str">' + escapeHtml(truncate(value, 200)) + '</span>';
      attachTreeEditor(row, row.querySelector('.val'), access, { kind: 'str', raw: value });
    } else if (value.__pfloat !== undefined) {
      row.innerHTML = keyHtml(key) + '<span class="val num" data-editable="1">' + value.__pfloat + '</span>';
      attachTreeEditor(row, row.querySelector('.val'), access, { kind: 'num', raw: value.__pfloat });
    } else if (value.__sym !== undefined) {
      row.innerHTML = keyHtml(key) + '<span class="type">:' + escapeHtml(truncate(value.__sym, 120)) + '</span>';
    } else if (value.__str !== undefined) {
      row.innerHTML = keyHtml(key) + '<span class="val str" data-editable="str">' + escapeHtml(truncate(value.__str, 200)) + '</span>';
      attachTreeEditor(row, row.querySelector('.val'), access, { kind: 'str', raw: value.__str });
    } else if (value.__bigint !== undefined) {
      row.innerHTML = keyHtml(key) + '<span class="val num">' + escapeHtml(value.__bigint) + '</span>';
    } else if (Array.isArray(value)) {
      row.innerHTML = keyHtml(key) + '<span class="type">[' + value.length + ']</span>';
      kidData = { kind: 'array', data: value };
    } else if (value.__hash !== undefined) {
      row.innerHTML = keyHtml(key) + '<span class="type">{hash ' + value.__hash.length + '}</span>';
      kidData = { kind: 'pairs', data: value.__hash };
    } else if (value.__obj !== undefined) {
      row.innerHTML = keyHtml(key) + '<span class="type">@' + escapeHtml(value.__obj) + '</span>';
      kidData = value.ivars ? { kind: 'object', data: value.ivars } : null;
    } else if (value.t === 'list' || value.t === 'tuple') {
      row.innerHTML = keyHtml(key) + '<span class="type">' + value.t + '[' + value.items.length + ']</span>';
      kidData = { kind: 'array', data: value.items };
    } else if (value.t === 'dict') {
      row.innerHTML = keyHtml(key) + '<span class="type">dict{' + value.entries.length + '}</span>';
      kidData = { kind: 'pairs', data: value.entries };
    } else if (value.t === 'global') {
      row.innerHTML = keyHtml(key) + '<span class="type">global ' + escapeHtml(value.module + '.' + value.name) + '</span>';
    } else if (value.t === 'obj' || value.t === 'newobj') {
      const cls = value.callable ? (value.callable.name || '') : '';
      row.innerHTML = keyHtml(key) + '<span class="type">obj:' + escapeHtml(cls) + '</span>';
      kidData = null;
      const sub = [];
      if (value.args) sub.push(['args', value.args]);
      if (value.state) sub.push(['state', value.state]);
      if (sub.length) kidData = { kind: 'pairs', data: sub };
    } else if (value.__userdef !== undefined) {
      row.innerHTML = keyHtml(key) + '<span class="type">u:' + escapeHtml(value.__userdef) + '</span>';
    } else if (value.__class !== undefined) {
      row.innerHTML = keyHtml(key) + '<span class="type">class ' + escapeHtml(value.__class) + '</span>';
    } else if (value && typeof value === 'object') {
      row.innerHTML = keyHtml(key) + '<span class="type">json{' + Object.keys(value).length + '}</span>';
      kidData = { kind: 'object', data: value };
    } else {
      row.innerHTML = keyHtml(key) + '<span class="val">' + escapeHtml(String(value)) + '</span>';
    }

    container.appendChild(row);

    if (kidData && depth < 30) {
      const kidsDiv = document.createElement('div');
      kidsDiv.className = 'kids';
      const filtered = filterKids(kidData.data);
      if (filtered.length) {
        const toggle = document.createElement('span');
        toggle.className = 'toggle open';
        row.prepend(toggle);
        const setOpen = (open) => {
          kidsDiv.classList.toggle('hidden', !open);
          toggle.className = 'toggle ' + (open ? 'open' : 'closed');
        };
        toggle.addEventListener('click', () => {
          setOpen(kidsDiv.classList.contains('hidden'));
        });
        for (const [k, v] of filtered) {
          const childEntry = kidData.kind === 'pairs' ? kidData.data.find((e) => Array.isArray(e) && String(e[0]) === String(k) && e[1] === v) : null;
          kidsDiv.appendChild(renderNode(v, k, depth + 1, kidData, childEntry));
        }
        container.appendChild(kidsDiv);
        if (treeFilter && depth > 1) setOpen(false);
      }
    }
    return container;
  }

  function filterKids(data) {
    const out = [];
    if (Array.isArray(data)) {
      // pair arrays (hash/dict/renpy) and plain arrays share this shape
      for (let i = 0; i < data.length; i++) {
        const entry = data[i];
        if (Array.isArray(entry)) {
          out.push([String(entry[0]), entry[1]]);
        } else {
          out.push([String(i), entry]);
        }
      }
    } else if (data && typeof data === 'object') {
      for (const ok of Reflect.ownKeys(data)) {
        out.push([String(ok), data[ok]]);
      }
    }
    return out;
  }

  function keyHtml(key) {
    return '<span class="key">' + escapeHtml(truncate(String(key), 80)) + '</span>';
  }

  function truncate(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // search
  $('treeSearch').addEventListener('input', (e) => {
    treeFilter = e.target.value;
    // simple: rebuild with filter (collapses deep nodes when filtering)
    buildTree();
  });

  setupUpload();
  setupDownload();
})();

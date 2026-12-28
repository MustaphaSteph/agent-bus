import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import { createRoot } from 'react-dom/client';
import { Check, Search } from 'lucide-react';

// Retain native form fields for validation, labels, React and existing form listeners.
// Only the popup is shared; an editable suggestions field still permits free text.
type Field = HTMLSelectElement | HTMLInputElement;
type Picker = { field: Field; panel: HTMLElement; close: () => void; filter: () => void };
let current: Picker | undefined;
let serial = 0;
const editable = (field: Field): field is HTMLInputElement => field instanceof HTMLInputElement;

function fieldFor(event: Event): Field | undefined {
  const el = event.composedPath()[0];
  if (el instanceof HTMLSelectElement && !el.multiple && el.size <= 1 && !el.matches('[aria-hidden=true],:disabled')) return el;
  if (el instanceof HTMLInputElement && el.dataset.busList && !el.readOnly && !el.matches(':disabled')) return el;
}

function useSuggestions(el: HTMLInputElement) {
  if (!el.hasAttribute('list')) return;
  el.dataset.busList = el.getAttribute('list')!;
  el.removeAttribute('list');
  el.autocomplete = 'off';
  el.setAttribute('role','combobox');
  el.setAttribute('aria-autocomplete','list');
  el.setAttribute('aria-expanded','false');
}

function enhance(node: Node) {
  if (node instanceof HTMLInputElement) useSuggestions(node);
  else if (node instanceof Element || node instanceof Document) {
    node.querySelectorAll<HTMLInputElement>('input[list]').forEach(useSuggestions);
  }
}

function open(field: Field, typed = '', filtering = false) {
  current?.close();
  const root = field.getRootNode() as Document | ShadowRoot;
  const source = editable(field) ? root.getElementById(field.dataset.busList!) : field;
  if (!(source instanceof HTMLDataListElement || source instanceof HTMLSelectElement)) return;

  const title = field.getAttribute('aria-label') || field.labels?.[0]?.firstChild?.textContent?.trim() || field.name || 'Options';
  const panel = document.createElement('div');
  panel.className = 'bus-picker';
  panel.popover = 'manual';
  const list = document.createElement('div');
  list.className = 'bp-items';
  list.id = 'bus-options-' + (++serial);
  list.setAttribute('role','listbox');
  list.setAttribute('aria-label',title);
  const empty = document.createElement('div');
  empty.className = 'bp-empty';
  empty.setAttribute('role','status');
  const search = document.createElement('input');
  const searchable = !editable(field) && (source.options.length > 6 || !!typed);
  const target = searchable ? search : field;
  const mark = document.createElement('span');
  const icon = createRoot(mark);
  icon.render(searchable ? <Search size={15} aria-hidden /> : <Check size={16} aria-hidden />);
  if (searchable) {
    const bar = document.createElement('div');
    bar.className = 'bp-search';
    search.placeholder = 'Search options';
    search.setAttribute('aria-label','Search ' + title);
    search.setAttribute('role','combobox');
    search.setAttribute('aria-autocomplete','list');
    search.autocomplete = 'off';
    search.value = typed;
    bar.append(mark,search);
    panel.append(bar);
  }
  const tick = document.createElement('span');
  const check = searchable ? createRoot(tick) : icon;
  if (searchable) check.render(<Check size={16} aria-hidden />);
  panel.append(list,empty);
  const host = field.closest('dialog[open]') || (root instanceof ShadowRoot ? root : document.body);
  host.append(panel);
  panel.showPopover();
  field.setAttribute('aria-expanded','true');
  target.setAttribute('aria-expanded','true');
  target.setAttribute('aria-controls',list.id);
  let stop = () => {};
  const events = new AbortController();
  const options = {signal:events.signal};
  let matches: HTMLOptionElement[] = [];
  let active = -1;
  let closed = false;
  let filtered = filtering;
  const observer = new MutationObserver(() => render(filtered));

  function close() {
    if (closed) return;
    closed = true;
    current = undefined;
    events.abort();
    observer.disconnect();
    stop();
    target.removeAttribute('aria-activedescendant');
    target.removeAttribute('aria-controls');
    if (editable(field)) field.setAttribute('aria-expanded','false');
    else field.removeAttribute('aria-expanded');
    icon.unmount();
    if (searchable) check.unmount();
    panel.remove();
  }
  function activate(i:number, scroll = true) {
    list.children[active]?.classList.remove('bp-active');
    active = i;
    const row = list.children[i] as HTMLElement | undefined;
    if (!row) return target.removeAttribute('aria-activedescendant');
    row.classList.add('bp-active');
    target.setAttribute('aria-activedescendant',row.id);
    if (!scroll) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }
  function render(filter:boolean) {
    filtered = filter;
    const query = (editable(field) ? filter ? field.value : '' : search.value).trim().toLowerCase();
    matches = Array.from(source!.querySelectorAll('option')).filter(o =>
      !o.hidden && !o.closest('optgroup[hidden]') && (!editable(field) || !!o.value) &&
      (o.label+' '+o.value).toLowerCase().includes(query));
    // A free-text field accepts new values; don't cover the next control with an empty menu.
    if(editable(field)&&filter&&!matches.length)return close();
    let selected = -1;
    const rows = matches.map((o,i) => {
      const row = document.createElement('div');
      const chosen = editable(field) ? o.value === field.value : o.selected;
      row.id = list.id+'-'+i;
      row.setAttribute('role','option');
      row.setAttribute('aria-selected',String(chosen));
      if (o.matches(':disabled')) row.setAttribute('aria-disabled','true');
      const name = document.createElement('span');
      name.textContent = editable(field) ? o.value : o.label || o.value;
      if (o.parentElement instanceof HTMLOptGroupElement || (editable(field) && o.label && o.label !== o.value)) {
        const group = document.createElement('small');
        group.textContent = o.parentElement instanceof HTMLOptGroupElement ? o.parentElement.label : o.label;
        name.append(group);
      }
      row.append(name);
      if (chosen && selected < 0) {
        selected = i;
        row.append(searchable ? tick : mark);
      }
      row.onpointermove = e => { if (e.pointerType === 'mouse' && !o.matches(':disabled')) activate(i,false); };
      row.onclick = () => commit(o);
      return row;
    });
    list.replaceChildren(...rows);
    empty.hidden = rows.length > 0;
    empty.textContent = rows.length ? '' : query ? 'No matching options' : 'No options available';
    activate(editable(field) ? -1 : selected < 0 ? matches.findIndex(o=>!o.matches(':disabled')) : selected);
    if (editable(field) && selected >= 0 && !filter) {
      list.scrollTop = (rows[selected].offsetTop - list.clientHeight/2);
    }
  }
  function commit(o:HTMLOptionElement) {
    if (closed || !source?.contains(o) || !field.isConnected || field.matches(':disabled') || o.matches(':disabled')) return;
    const changed = editable(field) ? field.value !== o.value : !o.selected;
    close();
    field.focus({preventScroll:true});
    if (!changed) return;
    if (editable(field)) field.value = o.value;
    else field.selectedIndex = o.index;
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.dispatchEvent(new Event('change',{bubbles:true}));
  }
  current = {field,panel,close,filter:()=>render(true)};
  render(filtering);
  if(closed)return;
  observer.observe(source,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['disabled','hidden','label','value','selected']});
  panel.addEventListener('mousedown',e=>{if(e.target!==search)e.preventDefault()},options);
  search.addEventListener('input',()=>render(true),options);
  window.addEventListener('keydown',e=>{
    if (e.isComposing || closed) return;
    if (e.key === 'Tab') {
      close();
      field.focus({preventScroll:true});
      return;
    }
    if (e.key === 'Escape') {
      close();
      field.focus({preventScroll:true});
    } else if (e.key === 'Enter' || (e.key === ' ' && target === field && !editable(field))) {
      if (active < 0 && editable(field)) return close();
      if (matches[active]) commit(matches[active]);
    } else if (['ArrowDown','ArrowUp'].includes(e.key) || (target instanceof HTMLSelectElement && ['Home','End'].includes(e.key))) {
      const step = e.key === 'ArrowUp' || e.key === 'End' ? -1 : 1;
      let i = active < 0 || ['Home','End'].includes(e.key) ? (step === 1 ? -1 : 0) : active;
      for(let n=0;n<matches.length;n++){
        i = (i + step + matches.length) % matches.length;
        if (!matches[i].matches(':disabled')) { activate(i); break; }
      }
    } else if (target instanceof HTMLSelectElement && e.key.length===1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      open(field,e.key);
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },{...options,capture:true});
  target.focus({preventScroll:true});
  if (!filtering && editable(field) && field.value && field.selectionStart===field.selectionEnd &&
      matches.some(o=>o.value===field.value)) field.select();
  const position = async () => {
    if (!field.getClientRects().length || field.matches(':disabled')) return close();
    const result = await computePosition(field,panel,{placement:'bottom-start',strategy:'fixed',middleware:[
      offset(5),flip({padding:8}),shift({padding:8}),
      size({padding:8,apply:({availableHeight,availableWidth,rects})=>{
        panel.style.width = Math.min(Math.max(212,rects.reference.width),availableWidth)+'px';
        panel.style.maxHeight = Math.min(328,Math.max(0,availableHeight))+'px';
      }})
    ]});
    if (closed) return;
    panel.style.left=result.x+'px';
    panel.style.top=result.y+'px';
    if (active>=0) activate(active);
  };
  stop = autoUpdate(field,panel,position);
}

if (typeof HTMLElement.prototype.showPopover === 'function') {
  enhance(document);
  new MutationObserver(records=>{
    if (current && (!current.field.isConnected || !current.field.getClientRects().length || current.field.matches(':disabled'))) current.close();
    for(const r of records)for(const node of r.addedNodes)enhance(node);
  }).observe(document,{childList:true,subtree:true});
  window.addEventListener('pointerdown',e=>{
    if (current && !e.composedPath().includes(current.panel) && fieldFor(e)!==current.field) current.close();
  },true);
  window.addEventListener('focusin',e=>{
    if (current && !e.composedPath().includes(current.panel) && fieldFor(e)!==current.field) current.close();
  },true);
  window.addEventListener('blur',()=>current?.close());
  window.addEventListener('hashchange',()=>current?.close());
  window.addEventListener('pagehide',()=>current?.close());
  document.addEventListener('close',()=>current?.close(),true);
  document.addEventListener('reset',()=>current?.close(),true);
  window.addEventListener('mousedown',e=>{
    if (fieldFor(e) instanceof HTMLSelectElement && e.button===0) e.preventDefault();
  },true);
  window.addEventListener('click',e=>{
    const field=fieldFor(e);
    if (!field) return;
    if (!editable(field)) e.preventDefault();
    if (current?.field === field) {
      if (!editable(field) || e.clientX > field.getBoundingClientRect().right - 32) current.close();
      return;
    }
    open(field);
  },true);
  window.addEventListener('input',e=>{
    const field=fieldFor(e);
    if (!field || !editable(field) || !e.isTrusted) return;
    if (current?.field===field) current.filter();
    else open(field,'',true);
  },true);
  window.addEventListener('keydown',e=>{
    const field=fieldFor(e);
    if (!field || current || e.isComposing || e.metaKey || e.ctrlKey) return;
    const typed=!editable(field) && e.key.length===1 && e.key!==' ';
    if (typed || ['ArrowDown','ArrowUp'].includes(e.key) || (!editable(field) && [' ','Enter','F4'].includes(e.key))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      open(field,typed?e.key:'');
    }
  },true);
}

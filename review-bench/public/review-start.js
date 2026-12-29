// 三个登记接口都按加入顺序返回，最后一项最新。只调整前端副本，不改登记和批注。
const reviewStart = (() => {
  const initial = new URLSearchParams(location.search);
  const pinned = initial.get('pin') === '1';
  function choose(entries, key, available, preferred) {
    entries.reverse();
    const target = preferred || (pinned && initial.get(key));
    return entries.find(entry => entry.id === target) || entries.find(available) || entries[0];
  }
  function show(key, id, index) {
    const params = new URLSearchParams({[key]: id});
    if (pinned) params.set('pin', '1');
    if (index != null) params.set('i', index);
    history.replaceState(null, '', '?' + params);
  }
  function imageIndex(id) {
    return initial.get('g') === id ? initial.get('i') : null;
  }
  function onReturn(canReload) {
    // 后退命中浏览器整页缓存时不会重新执行初始化。保留正在编辑或尚未存好的批注。
    addEventListener('pageshow', event => {
      if (event.persisted && !pinned && canReload()) location.reload();
    });
  }
  return {choose, show, imageIndex, onReturn};
})();

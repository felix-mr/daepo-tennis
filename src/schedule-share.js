const scheduleShare = (() => {
  function imageData(doc) {
    const label = id => builderModel.displayName(id, doc.profiles, doc.fixedPlayerIds);
    const matches = Object.values(doc.matches);
    return {
      date: doc.date,
      count: matches.length,
      rounds: Array.from({ length: 6 }, (_, i) => ({
        start: builderModel.time(480 + i * 30),
        end: builderModel.time(510 + i * 30),
        courts: [1, 2].map(floor => {
          const match = matches.find(m => m.round === i + 1 && m.floor === floor);
          return match ? [match.teamA.map(label), match.teamB.map(label)] : null;
        }),
      })),
    };
  }

  async function render(data) {
    const canvas = document.createElement('canvas');
    canvas.width = 1080; canvas.height = 1400;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('Canvas unavailable');
    const green = '#164b38', ink = '#182f26', muted = '#526e60';
    function box(x, y, w, h, color) {
      ctx.fillStyle = color; ctx.fillRect(x, y, w, h);
    }
    function text(value, x, y, size, color, { bold = false, align = 'left', width } = {}) {
      ctx.font = (bold ? '700 ' : '500 ') + size + 'px "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif';
      ctx.fillStyle = color; ctx.textAlign = align;
      if (width) ctx.fillText(value, x, y, width);
      else ctx.fillText(value, x, y);
    }
    box(0, 0, 1080, 1400, '#eef4ef');
    box(0, 0, 1080, 196, green);
    text('대포클럽 · 확정 대진표', 48, 64, 36, '#daf293', { bold: true });
    text(data.date, 48, 139, 60, '#fff', { bold: true });
    text(data.rounds[0].start + '–' + data.rounds.at(-1).end + ' · ' + data.count + '경기', 1032, 137, 32, '#fff', { align: 'right' });
    data.rounds.forEach((round, i) => {
      const y = 244 + i * 190;
      text(round.start + '–' + round.end, 48, y, 34, green, { bold: true });
      round.courts.forEach((teams, j) => {
        const x = 48 + j * 502;
        box(x, y + 14, 482, 126, '#fff');
        text((j + 1) + '층 코트', x + 20, y + 46, 25, green, { bold: true });
        if (!teams) { text('배정 없음', x + 241, y + 105, 30, muted, { align: 'center' }); return; }
        text(teams[0].join(' · '), x + 20, y + 104, 30, ink, { bold: true, width: 192 });
        text('vs', x + 241, y + 104, 23, muted, { align: 'center' });
        text(teams[1].join(' · '), x + 462, y + 104, 30, ink, { bold: true, align: 'right', width: 192 });
      });
    });
    try {
      const blob = await new Promise((resolve, reject) => canvas.toBlob(
        value => value ? resolve(value) : reject(Error('PNG unavailable')), 'image/png'));
      return new File([blob], '대포클럽-대진표-' + data.date + '.png', { type: 'image/png' });
    } finally { canvas.width = canvas.height = 1; }
  }

  const dialog = () => document.getElementById('schedule-share-dialog');
  let renderVersion = 0, dispose;
  function close() { if (dialog().open) dialog().close(); }
  async function open(doc) {
    const modal = dialog();
    if (modal.open) return;
    const version = ++renderVersion;
    const preview = modal.querySelector('img'), status = modal.querySelector('[role="status"]');
    const save = modal.querySelector('[download]'), share = modal.querySelector('[data-native-share]');
    const opener = document.activeElement;
    let url;
    dispose?.();
    dispose = () => {
      if (url) URL.revokeObjectURL(url);
      preview.removeAttribute('src'); preview.hidden = true;
      save.removeAttribute('href'); save.hidden = share.hidden = true;
      share.onclick = null; dispose = null;
    };
    modal.onclose = () => {
      if (modal.open) return;
      ++renderVersion;
      dispose?.();
      if (opener instanceof HTMLElement && opener.getClientRects().length) opener.focus({ preventScroll: true });
    };
    status.textContent = '대진표 이미지를 만드는 중…';
    modal.showModal();
    try {
      const file = await render(imageData(doc));
      if (!modal.open || version !== renderVersion) return;
      url = URL.createObjectURL(file);
      preview.src = url; preview.alt = doc.date + ' 대포클럽 확정 대진표'; preview.hidden = false;
      save.href = url; save.download = file.name; save.hidden = false;
      const payload = { files: [file] };
      let supported = false;
      try { supported = Boolean(navigator.share && navigator.canShare?.(payload)); } catch {}
      share.hidden = !supported; share.disabled = false;
      status.textContent = supported
        ? '이미지 공유를 누르고 공유 메뉴에서 카카오톡과 채팅방을 선택하세요.'
        : '이미지를 저장한 뒤 카카오톡 채팅방에 첨부하세요.';
      share.onclick = async () => {
        share.disabled = true;
        try { await navigator.share(payload); }
        catch (error) {
          if (error.name !== 'AbortError' && modal.open && version === renderVersion) {
            status.textContent = '공유를 열지 못했어요. 이미지를 저장해서 카카오톡에 첨부하세요.';
          }
        } finally { if (version === renderVersion) share.disabled = false; }
      };
    } catch {
      if (modal.open && version === renderVersion) status.textContent = '이미지를 만들지 못했어요. 닫고 다시 시도해 주세요.';
    }
  }
  return { imageData, open, close };
})();

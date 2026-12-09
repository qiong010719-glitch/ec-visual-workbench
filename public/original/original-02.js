function showUltraFastWarning() {
    const m = document.getElementById('ultraFastWarningModal');
    m.style.display = 'flex';
}

// ── 模式分段控件的滑块（v17.1）：跟着 .mode-active 走，不改 setModeUI 本身 ──
(function () {
    const seg = document.getElementById('modeSeg');
    const thumb = document.getElementById('modeThumb');
    if (!seg || !thumb) return;
    let raf = 0;
    function place() {
        raf = 0;
        // Hidden views have no slider geometry. Do not force layout while another
        // workspace is active; the dashboard observer schedules its return.
        if (!seg.getClientRects().length) return;
        const active = seg.querySelector('.mode-btn.mode-active');
        if (!active) { if (seg.classList.contains('has-thumb')) seg.classList.remove('has-thumb'); return; }
        const pad = 4;
        // Read geometry together, then write only changed values. classList.add
        // emits a mutation even when the token exists: observing that mutation
        // used to reschedule this function forever and retrigger Tailwind's scan.
        const width = active.offsetWidth + 'px';
        const transform = 'translateX(' + (active.offsetLeft - pad) + 'px)';
        if (thumb.style.width !== width) thumb.style.width = width;
        if (thumb.style.transform !== transform) thumb.style.transform = transform;
        if (!seg.classList.contains('has-thumb')) seg.classList.add('has-thumb');
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(place); };
    new MutationObserver(records => {
        if (records.some(record => record.target.matches('.mode-btn'))) schedule();
    }).observe(seg, { subtree: true, attributes: true, attributeFilter: ['class'] });
    const dash = document.getElementById('view-dashboard');
    if (dash) new MutationObserver(() => { schedule(); setTimeout(schedule, 60); }).observe(dash, { attributes: true, attributeFilter: ['class'] });
    if (window.ResizeObserver) new ResizeObserver(schedule).observe(seg);
    window.addEventListener('resize', schedule);
    schedule();
})();

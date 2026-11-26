window.__ModuleLoader__.load({
  id: 'dsh-combo-fixture-theme',
  factory() {
    return {
      name: 'combo-fixture-theme',
      apply(ctx) {
        ctx.effect(() => {
          const section = document.createElement('section');
          section.setAttribute('aria-label', 'Fixture theme');
          const overlay = document.createElement('div');
          overlay.dataset.testid = 'fixture-theme-overlay';
          overlay.textContent = 'Theme overlay';
          Object.assign(overlay.style, {
            position: 'fixed', right: '24px', bottom: '100px', zIndex: '11001',
            width: '176px', height: '48px', display: 'grid', placeItems: 'center',
            border: '1px solid #1c5648', background: 'rgba(182,232,222,.70)', color: '#16362e',
            font: '14px system-ui', pointerEvents: 'auto',
          });
          const toggle = document.createElement('button');
          toggle.dataset.testid = 'fixture-theme-toggle';
          toggle.type = 'button';
          toggle.textContent = 'Move theme overlay';
          toggle.setAttribute('aria-pressed', 'false');
          Object.assign(toggle.style, {
            position: 'fixed', right: '24px', bottom: '280px', zIndex: '11002',
            padding: '8px 12px', background: '#fff', color: '#16362e', border: '1px solid #1c5648',
          });
          toggle.addEventListener('click', () => {
            const active = toggle.getAttribute('aria-pressed') !== 'true';
            toggle.setAttribute('aria-pressed', String(active));
            overlay.style.bottom = active ? '200px' : '100px';
          });
          section.append(toggle, overlay);
          document.body.append(section);
          return () => section.remove();
        });
      },
    };
  },
});

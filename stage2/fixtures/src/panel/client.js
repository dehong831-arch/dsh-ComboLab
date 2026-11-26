window.__ModuleLoader__.load({
  id: 'dsh-combo-fixture-panel',
  factory() {
    return {
      name: 'combo-fixture-panel',
      apply(ctx) {
        ctx.effect(() => {
          const section = document.createElement('section');
          section.setAttribute('aria-label', 'Fixture panel');
          const opener = document.createElement('button');
          opener.dataset.testid = 'fixture-open-panel';
          opener.type = 'button';
          opener.textContent = 'Open fixture panel';
          Object.assign(opener.style, {
            position: 'fixed', bottom: '154px', right: '24px', zIndex: '11000',
            padding: '8px 12px', background: '#fff', color: '#152849', border: '1px solid #234e9c',
          });
          const button = document.createElement('button');
          button.dataset.testid = 'fixture-panel-button';
          button.type = 'button';
          button.textContent = 'Fixture panel action';
          button.hidden = true;
          Object.assign(button.style, {
            position: 'fixed', right: '24px', bottom: '100px', zIndex: '11000',
            width: '176px', height: '48px', background: '#e3eeff', color: '#152849', border: '1px solid #234e9c',
          });
          opener.addEventListener('click', () => { button.hidden = false; });
          section.append(opener, button);
          document.body.append(section);
          return () => section.remove();
        });
      },
    };
  },
});

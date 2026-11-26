window.__ModuleLoader__.load({
  id: 'dsh-combo-fixture-marker-c',
  factory() {
    return {
      name: 'combo-fixture-marker-c',
      apply(ctx) {
        ctx.effect(() => {
          globalThis.__comboStage4C = true;
          return () => { delete globalThis.__comboStage4C; };
        });
      },
    };
  },
});

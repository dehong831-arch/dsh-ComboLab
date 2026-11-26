window.__ModuleLoader__.load({
  id: 'dsh-combo-fixture-marker-d',
  factory() {
    return {
      name: 'combo-fixture-marker-d',
      apply(ctx) {
        ctx.effect(() => {
          globalThis.__comboStage4D = true;
          return () => { delete globalThis.__comboStage4D; };
        });
      },
    };
  },
});

const cases = [
  Object.freeze({ id: 'clear', label: '无遮挡对照', sha256: '39d67e280e9fa7e9455da825801ae3af8dc860528f1d99ec7ddfb094057f2366' }),
  Object.freeze({ id: 'blocked', label: '组合遮挡', sha256: '759fe7fa89c406086e1fc2dec151d1e92a744f4f2da2620dbd4bd6aaebad7b62' }),
];

export const sealedCases = Object.freeze(cases);
export const caseFor = (id) => sealedCases.find((item) => item.id === id);
export const panelRunId = /^run-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

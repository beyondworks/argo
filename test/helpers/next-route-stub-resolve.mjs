// register(new URL('./next-route-stub-resolve.mjs', import.meta.url)) — 'next/headers'는 대역(next-headers-stub.mjs)으로,
// 'next/server'는 plain node의 ESM 확장자 해석(next/server.js)으로 푼다. 라우트를 요청 스코프 밖에서 실제로 부를 때 쓴다.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'next/headers') return { url: new URL('./next-headers-stub.mjs', import.meta.url).href, shortCircuit: true };
  if (specifier === 'next/server') return nextResolve('next/server.js', context);
  return nextResolve(specifier, context);
}

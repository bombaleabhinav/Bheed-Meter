import { lazy, Suspense, type ComponentType } from "react";

/** Stand-in for next/dynamic in the static demo build (client-only, lazy). */
export default function dynamic<P extends object>(
  loader: () => Promise<ComponentType<P> | { default: ComponentType<P> }>,
  opts?: { ssr?: boolean; loading?: ComponentType },
): ComponentType<P> {
  const Lazy = lazy(async () => {
    const mod = await loader();
    return "default" in mod ? (mod as { default: ComponentType<P> }) : { default: mod as ComponentType<P> };
  });
  const Loading = opts?.loading;
  function Dynamic(props: P) {
    return (
      <Suspense fallback={Loading ? <Loading /> : null}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  return Dynamic;
}

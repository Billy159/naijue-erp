// The Node test runtime has withResolvers. Keep its type local to the test
// fixtures, since the browser application uses the ES2023 standard library.
const nativePromise = Promise as PromiseConstructor & {
  withResolvers<T>(): {
    promise: Promise<T>;
    resolve: (value: T | PromiseLike<T>) => void;
    reject: (reason?: unknown) => void;
  };
};

export function deferred<T>() {
  return nativePromise.withResolvers<T>();
}

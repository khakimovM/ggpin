import { SupplierCallTimeoutError, boundedSupplierCall } from '../supplier-call';

// D-108: one supplier call can never hold the only consumer of the order queue for ever.

describe('boundedSupplierCall', () => {
  it('gives back the result or the error of a call that ends in time', async () => {
    await expect(boundedSupplierCall(1_000, () => Promise.resolve('id'))).resolves.toBe('id');
    await expect(
      boundedSupplierCall(1_000, () => Promise.reject(new Error('HTTP 502'))),
    ).rejects.toThrow('HTTP 502');
  });

  it('aborts the signal at the timeout; an adapter that listens answers in the grace time', async () => {
    const call = (signal: AbortSignal) =>
      new Promise<string>((resolve) => {
        signal.addEventListener('abort', () => resolve('aborted'), { once: true });
      });
    await expect(boundedSupplierCall(20, call, 5_000)).resolves.toBe('aborted');
  });

  it('stops waiting for an adapter that ignores the signal', async () => {
    let signal: AbortSignal | undefined;
    const never = (given: AbortSignal) => {
      signal = given;
      return new Promise<string>(() => undefined);
    };
    await expect(boundedSupplierCall(10, never, 10)).rejects.toBeInstanceOf(
      SupplierCallTimeoutError,
    );
    expect(signal?.aborted).toBe(true);
  });
});

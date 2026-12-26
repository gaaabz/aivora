export class BrowserLease {
  #owner: string | undefined

  take(owner: string): boolean {
    this.#owner ??= owner
    return this.#owner === owner
  }

  release(owner: string): void {
    if (this.#owner === owner) this.#owner = undefined
  }
}

import assert from 'node:assert';

function installMockDom() {
  const prevHtmlElement = (globalThis as any).HTMLElement;
  const prevDocument = (globalThis as any).document;
  const prevCustomElements = (globalThis as any).customElements;

  class MockClassList {
    private names = new Set<string>();
    add(...names: string[]) { names.forEach(n => this.names.add(n)); }
    remove(...names: string[]) { names.forEach(n => this.names.delete(n)); }
    contains(name: string) { return this.names.has(name); }
  }

  class MockHTMLElement {
    tagName: string;
    children: any[] = [];
    parentNode: any = null;
    className = '';
    removed = false;
    style = { setProperty: () => {} };
    classList = new MockClassList();
    private attrs = new Map<string, string>();
    private listeners = new Map<string, Function[]>();

    constructor(tag = 'div') { this.tagName = tag.toUpperCase(); }
    setAttribute(name: string, value: any) { this.attrs.set(name, String(value)); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    hasAttribute(name: string) { return this.attrs.has(name); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    toggleAttribute(name: string, force?: boolean) {
      const next = force ?? !this.hasAttribute(name);
      if (next) this.setAttribute(name, '');
      else this.removeAttribute(name);
      return next;
    }
    appendChild(child: any) {
      if (child && typeof child === 'object') {
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    }
    append(...nodes: any[]) { nodes.forEach(n => this.appendChild(n)); }
    contains(node: any): boolean {
      if (node === this) return true;
      return this.children.some(c => c === node || (c && typeof c.contains === 'function' && c.contains(node)));
    }
    addEventListener(type: string, fn: Function) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type)!.push(fn);
    }
    removeEventListener(type: string, fn: Function) {
      const list = this.listeners.get(type);
      if (list) this.listeners.set(type, list.filter(f => f !== fn));
    }
    dispatchEvent(event: any) {
      for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
      return true;
    }
    remove() {
      this.removed = true;
      if (this.parentNode) {
        const siblings = this.parentNode.children;
        const idx = siblings.indexOf(this);
        if (idx >= 0) siblings.splice(idx, 1);
        this.parentNode = null;
      }
      this.disconnectedCallback?.();
    }
    focus() {}
    click() {}
  }

  const mockDocument = {
    createElement: (tag: string) => new MockHTMLElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    activeElement: null,
  };
  const mockCustomElements = { get: () => undefined, define: () => {} };

  (globalThis as any).HTMLElement = MockHTMLElement;
  (globalThis as any).document = mockDocument;
  (globalThis as any).customElements = mockCustomElements;

  return () => {
    (globalThis as any).HTMLElement = prevHtmlElement;
    (globalThis as any).document = prevDocument;
    (globalThis as any).customElements = prevCustomElements;
  };
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function runNotificationTests(): Promise<{ passed: number; failed: number }> {
  const restore = installMockDom();
  try {
    const mod = await import('../app/js/Notification.js?notification-test');
    return await runNotificationTestsWithMockDom(mod.Notification);
  } finally {
    restore();
  }
}

async function runNotificationTestsWithMockDom(Notification: any): Promise<{ passed: number; failed: number }> {
  let passed = 0;
  let failed = 0;

  const tests: Array<{ name: string; fn: () => Promise<void> | void }> = [
    {
      name: 'Timed toast pauses auto-dismiss and progress bar on hover, then resumes for the remaining time',
      fn: async () => {
        const toast = new Notification('Saved', { mode: 'toast', duration: 500, type: 'info' });
        toast.connectedCallback();

        await wait(40);
        toast.dispatchEvent({ type: 'mouseenter' });
        assert.strictEqual(toast.classList.contains('ui-toast-paused'), true);

        await wait(600);
        assert.strictEqual(toast.removed, false, 'toast dismissed while hovered');

        toast.dispatchEvent({ type: 'mouseleave' });
        assert.strictEqual(toast.classList.contains('ui-toast-paused'), false);

        await wait(120);
        assert.strictEqual(toast.removed, false, 'toast dropped the remaining time instead of resuming');

        await wait(440);
        assert.strictEqual(toast.removed, true, 'toast did not dismiss after the remaining time elapsed');
      },
    },
    {
      name: 'Timed toast pauses while focus is inside and resumes when focus leaves',
      fn: async () => {
        const toast = new Notification('Saved', { mode: 'toast', duration: 400, type: 'info' });
        toast.connectedCallback();

        toast.dispatchEvent({ type: 'focusin', target: toast.closeBtn });
        assert.strictEqual(toast.classList.contains('ui-toast-paused'), true);

        await wait(500);
        assert.strictEqual(toast.removed, false, 'toast dismissed while focused');

        // Moving focus within the toast must not resume the timer.
        toast.dispatchEvent({ type: 'focusout', relatedTarget: toast.content });
        assert.strictEqual(toast.classList.contains('ui-toast-paused'), true);

        toast.dispatchEvent({ type: 'focusout', relatedTarget: null });
        assert.strictEqual(toast.classList.contains('ui-toast-paused'), false);

        await wait(100);
        assert.strictEqual(toast.removed, false);

        await wait(360);
        assert.strictEqual(toast.removed, true);
      },
    },
    {
      name: 'Persistent toast without duration is unaffected by hover',
      fn: async () => {
        const toast = new Notification('Saved', { mode: 'toast', type: 'info' });
        toast.connectedCallback();

        toast.dispatchEvent({ type: 'mouseenter' });
        assert.strictEqual(toast.classList.contains('ui-toast-paused'), false);
        assert.strictEqual(toast.children.some((c: any) => c.className === 'ui-toast-progress'), false);

        await wait(80);
        assert.strictEqual(toast.removed, false);
      },
    },
  ];

  console.log('\n--- Running Notification Test Suite ---');
  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`  ✓ ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`  ✗ ${t.name}`);
      console.error(err);
    }
  }
  return { passed, failed };
}


if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  runNotificationTests().then((result) => {
    process.exit(result.failed > 0 ? 1 : 0);
  });
}

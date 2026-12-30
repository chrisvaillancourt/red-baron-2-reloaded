/**
 * Values the page shows every frame. A live value is stated each frame and written only when
 * it changes, so a frame in which nothing changed leaves the page alone.
 *
 * It remembers what it wrote last instead of reading the page back. So it has to be the only
 * writer of what it writes, and it is made together with its element: a rebuilt element gets
 * new live values. Where something else writes the same property (a slider the player drags),
 * compare with the element itself.
 */

const NOTHING_YET = Symbol('nothing yet');

/** No objects: one changed in place would look the same as before. */
type Plain = string | number | boolean | null | undefined;

/**
 * `write`, run only when one of its (up to four) arguments differs from the last call's.
 * The first call always writes.
 */
export function live<A extends [Plain, Plain?, Plain?, Plain?]>(write: (...args: A) => void): (...args: A) => void {
  // Four variables, not an array: dozens of these run every frame, and an array each would be garbage.
  let a: unknown = NOTHING_YET;
  let b: unknown;
  let c: unknown;
  let d: unknown;
  const set = (a1: unknown, b1?: unknown, c1?: unknown, d1?: unknown) => {
    if (Object.is(a, a1) && Object.is(b, b1) && Object.is(c, c1) && Object.is(d, d1)) return;
    a = a1;
    b = b1;
    c = c1;
    d = d1;
    (write as typeof set)(a1, b1, c1, d1);
  };
  return set as (...args: A) => void;
}

export function liveText(el: Element): (text: string | number) => void {
  return live((text) => {
    el.textContent = String(text);
  });
}

export function liveClass(el: Element, name: string): (on: boolean) => void {
  return live((on) => {
    el.classList.toggle(name, on);
  });
}

export function liveStyle(el: HTMLElement, property: 'transform' | 'opacity' | 'width' | 'height'): (value: string) => void {
  return live((value) => {
    el.style[property] = value;
  });
}

/** The length of a bar, in whole per cent of its box. */
export function liveBar(el: HTMLElement, side: 'width' | 'height'): (percent: number) => void {
  return live((percent) => {
    el.style[side] = `${percent}%`;
  });
}

export function liveAttr(el: Element, name: string): (value: string) => void {
  return live((value) => {
    el.setAttribute(name, value);
  });
}

/** One child of `parent` per item: made when the list first needs it, dropped when it gets shorter. */
export function liveList<T>(parent: Element, make: () => { el: Element; update(item: T): void }): (items: readonly T[]) => void {
  const rows: ReturnType<typeof make>[] = [];
  return (items) => {
    while (rows.length > items.length) rows.pop()!.el.remove();
    items.forEach((item, i) => {
      if (i === rows.length) {
        const row = make();
        rows.push(row);
        parent.append(row.el);
      }
      rows[i].update(item);
    });
  };
}

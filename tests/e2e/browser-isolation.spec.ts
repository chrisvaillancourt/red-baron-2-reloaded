import { drawing, expect, test, type Page } from './fixtures';

const startupGamepads = (page: Page) => page.evaluate(() => (window as Window & { __startupGamepads?: string[] }).__startupGamepads);

test('controller isolation precedes page startup and survives reloads and new pages', async ({ page, context }) => {
  // Model a connected controller at the browser API boundary. The context's own
  // navigator override must hide it before even the first application script reads input.
  await context.route('**/controller-probe', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<script>
      Navigator.prototype.getGamepads = () => [{ id: 'connected physical controller' }];
      window.__startupGamepads = Array.from(navigator.getGamepads(), (pad) => pad.id);
    </script>`,
    }),
  );

  await page.goto('/controller-probe');
  expect(await startupGamepads(page)).toEqual([]);
  await page.reload();
  expect(await startupGamepads(page)).toEqual([]);

  const secondPage = await context.newPage();
  await secondPage.goto('/controller-probe');
  expect(await startupGamepads(secondPage)).toEqual([]);
  await secondPage.close();
});

test('without a GPU, the page draws only for what looks at the picture', async ({ page, browser }) => {
  test.skip(!process.env.E2E_SWIFTSHADER, 'on a GPU every frame is drawn');
  const other = await browser.newContext(); // The fixture has to reach the contexts that specs open themselves.
  for (const p of [page, await other.newPage()]) {
    await p.goto('about:blank');
    // Draw one point over the whole canvas, and the same into a texture; say whether each arrived.
    const draw = () =>
      p.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2')!;
        const program = gl.createProgram();
        const sources: [number, string][] = [
          [gl.VERTEX_SHADER, 'void main() { gl_Position = vec4(0, 0, 0, 1); gl_PointSize = 400.0; }'],
          [gl.FRAGMENT_SHADER, 'void main() { gl_FragColor = vec4(1); }'],
        ];
        for (const [type, source] of sources) {
          const shader = gl.createShader(type)!;
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        gl.useProgram(program);
        const arrived = () => {
          gl.drawArrays(gl.POINTS, 0, 1);
          const pixel = new Uint8Array(4);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          return pixel[0] === 255;
        };
        const screen = arrived();
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
        return { screen, texture: arrived() };
      });
    expect(await draw()).toEqual({ screen: false, texture: true });
    expect(await drawing(p, draw)).toEqual({ screen: true, texture: true });
    const afterPicture = drawing(p, async () => {
      await p.screenshot();
      return draw();
    });
    expect(await afterPicture).toEqual({ screen: true, texture: true });
    expect(await draw()).toEqual({ screen: false, texture: true });
  }
  await other.close();
});

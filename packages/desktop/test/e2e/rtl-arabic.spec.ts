import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { launchWithMarkdown, sendIpcToRenderer } from './helpers'

const readSliderGeometry = async(page: Page) => page.evaluate(() => {
  const sliders = Array.from(document.querySelectorAll('.pref-range-item .el-slider:not(.is-vertical)'))
  return sliders.map((slider) => {
    const runway = slider.querySelector('.el-slider__runway')!.getBoundingClientRect()
    const bar = slider.querySelector('.el-slider__bar')!.getBoundingClientRect()
    const button = slider.querySelector('.el-slider__button')!.getBoundingClientRect()
    return {
      runway: { left: runway.left, right: runway.right, width: runway.width },
      bar: { left: bar.left, right: bar.right, width: bar.width },
      button: { center: button.left + button.width / 2 },
      transform: getComputedStyle(slider).transform
    }
  })
})

const readWindowMenuPopup = async(app: ElectronApplication, page: Page) => {
  const promise = app.evaluate(({ Menu, ipcMain }) => new Promise<{ x?: number; y?: number }>((resolve) => {
    const menu = Menu.getApplicationMenu()
    // Keep the native menu from grabbing OS focus during tests; the emission
    // coordinates are what the renderer controls.
    if (menu) menu.popup = () => {}
    ipcMain.once('mt::menu::popup-application', (_event, position) => resolve(position ?? {}))
  }))
  await page.locator('.frameless-titlebar-menu').click()
  return promise
}

// Arabic is the first RTL interface language. The UI shell must mirror while
// the document keeps its own text direction and code/alerts stay usable.
test('Arabic UI mirrors the shell, keeps LTR islands intact, and handles live switches', async() => {
  const markdown = [
    '# عنوان عربي',
    '',
    'فقرة عربية للاختبار.',
    '',
    '```ts',
    'export const value = 1',
    '```',
    '',
    '> [!NOTE]',
    '> ملاحظة مهمة',
    ''
  ].join('\n')
  const { app, page } = await launchWithMarkdown(markdown, {
    preferences: {
      language: 'ar',
      textDirection: 'rtl',
      githubAlerts: true
    }
  })
  try {
    await expect.poll(() => page.evaluate(() => ({
      dir: document.documentElement.dir,
      lang: document.documentElement.lang,
      search: window.location.search
    }))).toMatchObject({ dir: 'rtl', lang: 'ar' })

    const search = await page.evaluate(() => window.location.search)
    expect(search).toContain('lang=ar')
    expect(search).toContain('dir=rtl')

    await sendIpcToRenderer(app, 'mt::set-view-layout', {
      showSideBar: true,
      showTabBar: true,
      rightColumn: 'files'
    })

    await expect.poll(() => page.evaluate(() => {
      const sideBar = document.querySelector('.side-bar')?.getBoundingClientRect()
      return !!sideBar && sideBar.width > 0
    })).toBe(true)

    const win = await app.browserWindow(page)
    await win.evaluate(window => window.setContentSize(1280, 800))
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280)

    const layout = await page.evaluate(() => {
      const rect = (selector: string): { x: number; width: number; height: number } | null => {
        const element = document.querySelector(selector)
        if (!element) return null
        const box = element.getBoundingClientRect()
        return { x: box.x, width: box.width, height: box.height }
      }
      const style = (selector: string, property: string): string => {
        const element = document.querySelector(selector)
        return element ? getComputedStyle(element).getPropertyValue(property) : ''
      }
      const workspace = document.querySelector('.editor-with-tabs > .container') as HTMLElement | null
      const label = document.querySelector('.document-statistics-trigger__label')?.getBoundingClientRect()
      const value = document.querySelector('.document-statistics-trigger__value')?.getBoundingClientRect()
      return {
        windowWidth: window.innerWidth,
        platform: window.electron.process.platform,
        sideBar: rect('.side-bar'),
        editorMiddle: rect('.editor-middle'),
        leftToolbar: rect('.left-toolbar'),
        windowControls: rect('.window-controls'),
        outline: rect('.document-outline'),
        editorDir: document.querySelector('.editor-wrapper')?.getAttribute('dir'),
        codeDirection: style('.mu-code-block', 'direction'),
        alertBorderRight: style('.mu-github-alert', 'border-right-width'),
        alertBorderLeft: style('.mu-github-alert', 'border-left-width'),
        sideBarBorderLeft: style('.side-bar', 'border-left-width'),
        sideBarBorderRight: style('.side-bar', 'border-right-width'),
        hasBdiFilename: !!document.querySelector('.tabs-container li bdi[dir="ltr"]'),
        triggerGap: label && value ? label.x - (value.x + value.width) : -1,
        horizontalOverflow: workspace ? workspace.scrollWidth - workspace.clientWidth : -1
      }
    })

    const { sideBar, editorMiddle, outline, leftToolbar, windowControls } = layout
    expect(sideBar).not.toBeNull()
    expect(editorMiddle).not.toBeNull()
    expect(outline).not.toBeNull()
    expect(leftToolbar).not.toBeNull()
    expect(windowControls).not.toBeNull()
    if (!sideBar || !editorMiddle || !outline || !leftToolbar || !windowControls) {
      throw new Error('Expected the editor shell to be rendered')
    }

    expect(sideBar.x).toBeGreaterThanOrEqual(editorMiddle.x + editorMiddle.width)
    expect(layout.sideBarBorderLeft).toBe('1px')
    expect(layout.sideBarBorderRight).toBe('0px')

    // Menu + word count move to the right; window controls move to the left on non-macOS.
    expect(leftToolbar.x).toBeGreaterThan(layout.windowWidth / 2)
    if (layout.platform !== 'darwin') {
      expect(windowControls.x).toBeLessThan(layout.windowWidth / 2)
    }

    // `tocPosition: left` stays physical left in RTL instead of following the
    // right-to-left flex order of the editor container.
    expect(outline.x).toBeLessThan(50)

    expect(layout.editorDir).toBe('rtl')
    expect(layout.codeDirection).toBe('ltr')
    expect(layout.alertBorderRight).toBe('4px')
    expect(layout.alertBorderLeft).toBe('0px')
    expect(layout.hasBdiFilename).toBe(true)
    expect(layout.triggerGap).toBeGreaterThanOrEqual(4)
    expect(layout.horizontalOverflow).toBeLessThanOrEqual(0)

    // The RTL custom-titlebar menu anchors at the menu button's right edge and
    // stays inside the window bounds (non-macOS custom-titlebar hosts only).
    if (layout.platform !== 'darwin') {
      const menuButton = await page.locator('.frameless-titlebar-menu').boundingBox()
      if (!menuButton) throw new Error('Missing custom titlebar menu button')
      const menuPopup = await readWindowMenuPopup(app, page)
      expect(menuPopup.x).toBe(Math.round(menuButton.x + menuButton.width))
      expect(menuPopup.x).toBeLessThanOrEqual(layout.windowWidth - 1)
      expect(menuPopup.y).toBe(Math.round(menuButton.y + menuButton.height))
    }

    // The Find bar is UI chrome: its direction and physical side follow the UI
    // language rather than the document `textDirection` on `.editor-wrapper`, so
    // both RTL and LTR documents keep the bar at the same left inset in RTL UI.
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
    await expect(page.locator('.search-bar')).toBeVisible({ timeout: 5000 })
    const rtlSearch = await page.evaluate(() => {
      const bar = document.querySelector('.search-bar')!
      const wrapper = document.querySelector('.editor-wrapper')!.getBoundingClientRect()
      const rect = bar.getBoundingClientRect()
      return {
        dir: getComputedStyle(bar).direction,
        leftGap: rect.left - wrapper.left,
        rightGap: wrapper.right - rect.right
      }
    })
    expect(rtlSearch.dir).toBe('rtl')
    expect(rtlSearch.leftGap).toBeCloseTo(20, 0)
    expect(rtlSearch.rightGap).toBeGreaterThan(100)
    await page.keyboard.press('Escape')
    await expect(page.locator('.search-bar')).toBeHidden()

    // With an LTR document inside the RTL shell, the search bar keeps RTL chrome
    // direction and the same physical side.
    await sendIpcToRenderer(app, 'mt::user-preference', { textDirection: 'ltr' })
    await sendIpcToRenderer(app, 'mt::editor-edit-action', 'find')
    await expect(page.locator('.search-bar')).toBeVisible({ timeout: 5000 })
    const ltrDocSearch = await page.evaluate(() => {
      const bar = document.querySelector('.search-bar')!
      const wrapper = document.querySelector('.editor-wrapper')!.getBoundingClientRect()
      const rect = bar.getBoundingClientRect()
      return {
        wrapperDir: document.querySelector('.editor-wrapper')!.getAttribute('dir'),
        dir: getComputedStyle(bar).direction,
        leftGap: rect.left - wrapper.left
      }
    })
    expect(ltrDocSearch.wrapperDir).toBe('ltr')
    expect(ltrDocSearch.dir).toBe('rtl')
    expect(ltrDocSearch.leftGap).toBeCloseTo(20, 0)
    await page.keyboard.press('Escape')
    await expect(page.locator('.search-bar')).toBeHidden()
    await sendIpcToRenderer(app, 'mt::user-preference', { textDirection: 'rtl' })

    // Document statistics popover and reading-mode switch use RTL thumb placement.
    await page.locator('.document-statistics-trigger').hover()
    const popover = page.locator('.document-statistics-popover')
    await expect(popover).toBeVisible()
    const popoverStyle = await popover.locator('.el-switch__action').first().evaluate((el) => {
      const track = el.parentElement!.getBoundingClientRect()
      const action = el.getBoundingClientRect()
      return {
        right: getComputedStyle(el).right,
        inRightHalf: action.x + action.width / 2 > track.x + track.width / 2
      }
    })
    expect(popoverStyle.right).toBe('1px')
    expect(popoverStyle.inRightHalf).toBe(true)
    await page.keyboard.press('Escape')
    await page.mouse.move(2, 200)
    await expect(popover).toBeHidden()

    // Docked outline (`showToc: true`) keeps toggle and bulk buttons separated on both sides.
    await sendIpcToRenderer(app, 'mt::set-view-layout', { showToc: true })
    await expect(page.locator('.document-outline')).toHaveClass(/is-expanded/)
    const checkOutlineOverlap = async() => page.evaluate(() => {
      const toggle = document.querySelector('.outline-toggle')?.getBoundingClientRect()
      const bulk = document.querySelector('.outline-bulk-toggle')?.getBoundingClientRect()
      if (!toggle || !bulk) return null
      return {
        toggle: { x: toggle.x, right: toggle.right },
        bulk: { x: bulk.x, right: bulk.right },
        intersects: toggle.x < bulk.right && bulk.x < toggle.right
      }
    })
    const leftOutline = await checkOutlineOverlap()
    expect(leftOutline).not.toBeNull()
    expect(leftOutline!.intersects).toBe(false)
    expect(leftOutline!.toggle.right).toBeLessThanOrEqual(leftOutline!.bulk.x)

    await page.evaluate(() => {
      const root = document.querySelector('#app') as Element & {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, { outlinePosition: string }> } } } }
      }
      root.__vue_app__.config.globalProperties.$pinia._s.get('layout')!.outlinePosition = 'right'
    })
    await expect(page.locator('.document-outline')).toHaveClass(/is-right/)
    const rightOutline = await checkOutlineOverlap()
    expect(rightOutline).not.toBeNull()
    expect(rightOutline!.intersects).toBe(false)
    expect(rightOutline!.bulk.right).toBeLessThanOrEqual(rightOutline!.toggle.x)

    // Mouse drag on `.drag-bar` toward the left widens the right-docked sidebar in RTL.
    const widthBefore = await page.locator('.side-bar').evaluate(el => el.getBoundingClientRect().width)
    const dragBox = await page.locator('.side-bar .drag-bar').boundingBox()
    if (!dragBox) throw new Error('Missing sidebar drag bar')
    const startX = dragBox.x + dragBox.width / 2
    const startY = dragBox.y + 80
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX - 60, startY, { steps: 5 })
    await page.mouse.up()
    await expect.poll(() => page.locator('.side-bar').evaluate(el => el.getBoundingClientRect().width))
      .toBeGreaterThanOrEqual(widthBefore + 40)

    // Live language switch ar -> en -> ar updates root direction and sidebar side.
    await sendIpcToRenderer(app, 'language-changed', 'en')
    await sendIpcToRenderer(app, 'mt::user-preference', { language: 'en' })
    await expect.poll(() => page.evaluate(() => ({
      dir: document.documentElement.dir,
      lang: document.documentElement.lang
    }))).toEqual({ dir: 'ltr', lang: 'en' })
    await expect.poll(() => page.evaluate(() => {
      const box = document.querySelector('.side-bar')?.getBoundingClientRect()
      return {
        onLeft: !!box && box.x <= 1,
        borderRight: getComputedStyle(document.querySelector('.side-bar')!).getPropertyValue('border-right-width'),
        borderLeft: getComputedStyle(document.querySelector('.side-bar')!).getPropertyValue('border-left-width')
      }
    })).toEqual({ onLeft: true, borderRight: '1px', borderLeft: '0px' })

    await sendIpcToRenderer(app, 'language-changed', 'ar')
    await sendIpcToRenderer(app, 'mt::user-preference', { language: 'ar' })
    await expect.poll(() => page.evaluate(() => ({
      dir: document.documentElement.dir,
      lang: document.documentElement.lang
    }))).toEqual({ dir: 'rtl', lang: 'ar' })
    await expect.poll(() => page.evaluate(() => {
      const box = document.querySelector('.side-bar')?.getBoundingClientRect()
      return !!box && box.x >= window.innerWidth - box.width - 1
    })).toBe(true)

    // Preferences window: RTL from first paint, mirrored sidebar, search icon offset, no italic notes, RTL switch.
    const settingsPromise = app.waitForEvent('window')
    await page.evaluate(() => window.electron.ipcRenderer.send('mt::open-setting-window'))
    const settings = await settingsPromise
    await settings.waitForLoadState('domcontentloaded')
    await expect.poll(() => settings.evaluate(() => ({
      dir: document.documentElement.dir,
      lang: document.documentElement.lang,
      search: window.location.search
    }))).toMatchObject({ dir: 'rtl', lang: 'ar' })
    expect(await settings.evaluate(() => window.location.search)).toContain('lang=ar')

    await expect(settings.locator('.pref-general h4')).toBeVisible()
    const prefLayout = await settings.evaluate(() => {
      const side = document.querySelector('.pref-sidebar')?.getBoundingClientRect()
      const content = document.querySelector('.pref-content')?.getBoundingClientRect()
      const prefix = document.querySelector('.pref-sidebar .el-input__prefix-inner > :last-child') as HTMLElement | null
      const prefixStyle = prefix ? getComputedStyle(prefix) : null
      const notes = document.querySelector('.pref-container .notes')
      const sw = document.querySelector('.pref-container .el-switch__action') as HTMLElement | null
      const swTrack = sw?.parentElement?.getBoundingClientRect()
      const swBox = sw?.getBoundingClientRect()
      return {
        sidebarOnRight: !!side && !!content && side.x >= content.x + content.width - 1,
        prefixMarginLeft: prefixStyle?.marginLeft ?? '',
        prefixMarginRight: prefixStyle?.marginRight ?? '',
        notesFontStyle: notes ? getComputedStyle(notes).fontStyle : '',
        switchActionRight: sw ? getComputedStyle(sw).right : '',
        switchActionInRightHalf: !!(swTrack && swBox && swBox.x + swBox.width / 2 > swTrack.x + swTrack.width / 2)
      }
    })
    expect(prefLayout.sidebarOnRight).toBe(true)
    expect(prefLayout.prefixMarginLeft).toBe('8px')
    expect(prefLayout.prefixMarginRight).toBe('0px')
    expect(prefLayout.notesFontStyle).toBe('normal')
    expect(prefLayout.switchActionRight).toBe('1px')
    expect(prefLayout.switchActionInRightHalf).toBe(true)

    // Preference sliders mirror their fill/thumb from the right in RTL without
    // breaking pointer input: clicking near the right edge selects a low value
    // and dragging toward the left increases it.
    await settings.getByRole('button', { name: 'المظهر', exact: true }).click()
    await expect(settings.locator('.pref-range-item .el-slider')).toHaveCount(3)
    const sliderGeometry = await readSliderGeometry(settings)
    expect(sliderGeometry).toHaveLength(3)
    for (const slider of sliderGeometry) {
      expect(slider.transform).not.toBe('none')
      expect(slider.button.center).toBeGreaterThan(slider.runway.left + slider.runway.width / 2)
    }
    const fontSizeSlider = settings.locator('#setting-fontSize .el-slider')
    await fontSizeSlider.scrollIntoViewIfNeeded()
    await settings.waitForTimeout(200)
    const runway = await fontSizeSlider.locator('.el-slider__runway').boundingBox()
    if (!runway) throw new Error('Missing font-size slider runway')
    const before = await fontSizeSlider.locator('[role="slider"]').getAttribute('aria-valuenow')
    const clickY = runway.y + runway.height / 2
    await settings.mouse.move(runway.x + runway.width - 6, clickY)
    await settings.mouse.down()
    await settings.mouse.up()
    await expect.poll(() => fontSizeSlider.locator('[role="slider"]').getAttribute('aria-valuenow'))
      .not.toBe(before)
    const afterClick = Number(await fontSizeSlider.locator('[role="slider"]').getAttribute('aria-valuenow'))
    expect(afterClick).toBeLessThanOrEqual(14)
    const thumb = await fontSizeSlider.locator('.el-slider__button').boundingBox()
    if (!thumb) throw new Error('Missing slider thumb')
    const dragY = runway.y + runway.height / 2
    await settings.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2)
    await settings.mouse.down()
    await settings.mouse.move(runway.x + runway.width / 2 + 40, dragY, { steps: 8 })
    await settings.mouse.up()
    await expect.poll(() => fontSizeSlider.locator('[role="slider"]').getAttribute('aria-valuenow'))
      .not.toBe(String(afterClick))
    const afterDrag = Number(await fontSizeSlider.locator('[role="slider"]').getAttribute('aria-valuenow'))
    expect(afterDrag).toBeGreaterThan(afterClick)

    // Close Preferences so `sendIpcToRenderer` (which targets getAllWindows()[0])
    // reaches the editor window again for the remaining editor-level checks.
    const settingsWin = await app.browserWindow(settings)
    const settingsClosed = settings.waitForEvent('close')
    await settingsWin.evaluate(w => w.close())
    await settingsClosed

    // The command palette search input must not overflow its 500px dialog.
    await sendIpcToRenderer(app, 'mt::show-command-palette')
    await expect(page.locator('.command-palette input.search')).toBeVisible({ timeout: 8000 })
    const paletteOverflow = await page.evaluate(() => {
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('.el-dialog'))
      const activeDialog = dialogs.find(d => d.getBoundingClientRect().width > 0) ?? null
      const input = document.querySelector<HTMLElement>('.command-palette input.search')
      return {
        dialogOverflow: activeDialog ? activeDialog.scrollWidth - activeDialog.clientWidth : null,
        inputWidth: input ? input.getBoundingClientRect().width : null
      }
    })
    expect(paletteOverflow.dialogOverflow).toBeLessThanOrEqual(0)
    await page.keyboard.press('Escape')

    // Export dialog in RTL: page-size code is not clipped and the numeric input
    // spin controls sit on the physical left (inline-end).
    await sendIpcToRenderer(app, 'mt::show-export-dialog', 'pdf')
    const exportDialog = page.locator('.print-settings-dialog')
    await expect(exportDialog.locator('.page-size-select')).toBeVisible()
    const exportMetrics = await page.evaluate(() => {
      const placeholder = document.querySelector('.page-size-select .el-select__placeholder') as HTMLElement
      const inputNumber = document.querySelector('.print-settings-dialog .el-input-number') as HTMLElement
      const box = inputNumber.getBoundingClientRect()
      const increase = inputNumber.querySelector('.el-input-number__increase')!.getBoundingClientRect()
      const decrease = inputNumber.querySelector('.el-input-number__decrease')!.getBoundingClientRect()
      return {
        placeholderDir: getComputedStyle(placeholder).direction,
        placeholderClipped: placeholder.scrollWidth > placeholder.clientWidth + 1,
        increaseOnLeft: increase.left - box.left < box.right - increase.right,
        decreaseOnLeft: decrease.left - box.left < box.right - decrease.right
      }
    })
    expect(exportMetrics.placeholderDir).toBe('ltr')
    expect(exportMetrics.placeholderClipped).toBe(false)
    expect(exportMetrics.increaseOnLeft).toBe(true)
    expect(exportMetrics.decreaseOnLeft).toBe(true)
    await page.keyboard.press('Escape')

    // Sidebar search view flips its back arrow in RTL.
    await page.evaluate(() => {
      const root = document.querySelector('#app') as Element & {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, { SET_LAYOUT: (l: unknown) => void }> } } } }
      }
      root.__vue_app__.config.globalProperties.$pinia._s.get('layout')!.SET_LAYOUT({
        rightColumn: 'search',
        showSideBar: true
      })
    })
    await expect(page.locator('.side-bar-search .back-button')).toBeVisible()
    const backArrowTransform = await page.locator('.side-bar-search .back-button .el-icon').evaluate(el => getComputedStyle(el).transform)
    expect(backArrowTransform).not.toBe('none')
  } finally {
    await app.close()
  }
})

test('RTL preference sliders mirror and drag in LTR without changing LTR layout', async() => {
  const { app, page } = await launchWithMarkdown('# English\n\nBody', {
    preferences: { language: 'en', textDirection: 'ltr' }
  })
  try {
    await expect.poll(() => page.evaluate(() => document.documentElement.dir)).toBe('ltr')
    const settingsPromise = app.waitForEvent('window')
    await page.evaluate(() => window.electron.ipcRenderer.send('mt::open-setting-window'))
    const settings = await settingsPromise
    await settings.waitForLoadState('domcontentloaded')
    await expect.poll(() => settings.evaluate(() => document.documentElement.dir)).toBe('ltr')
    await settings.getByRole('button', { name: 'Appearance', exact: true }).click()
    await expect(settings.locator('.pref-range-item .el-slider')).toHaveCount(3)
    const geometry = await readSliderGeometry(settings)
    for (const slider of geometry) {
      expect(slider.transform).toBe('none')
      expect(slider.bar.left).toBeCloseTo(slider.runway.left, 0)
    }
    const fontSizeSlider = settings.locator('#setting-fontSize .el-slider')
    await fontSizeSlider.scrollIntoViewIfNeeded()
    await settings.waitForTimeout(200)
    const runway = await fontSizeSlider.locator('.el-slider__runway').boundingBox()
    if (!runway) throw new Error('Missing font-size slider runway')
    const before = await fontSizeSlider.locator('[role="slider"]').getAttribute('aria-valuenow')
    await settings.mouse.move(runway.x + 6, runway.y + runway.height / 2)
    await settings.mouse.down()
    await settings.mouse.up()
    await expect.poll(() => fontSizeSlider.locator('[role="slider"]').getAttribute('aria-valuenow'))
      .not.toBe(before)
    const after = Number(await fontSizeSlider.locator('[role="slider"]').getAttribute('aria-valuenow'))
    expect(after).toBeLessThanOrEqual(14)
  } finally {
    await app.close()
  }
})

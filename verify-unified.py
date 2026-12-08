"""Exercise the single HTML build with isolated browser storage and network routes."""

import json
from pathlib import Path
import re
import sys
from tempfile import mkdtemp
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).parent
EDITOR = ROOT / 'hosted/site/index.html'
SITE = EDITOR.parent
ORIGIN = 'https://knot-fixture.example'


def await_save(page):
    page.wait_for_function("()=>Workspace.phase==='saved' && sameSnapshot(Workspace.saved, boardSnapshot())")


def file_text(page, path):
    return page.evaluate("""async path => {
        const handle = await fileHandle(await fixtureFolder, path);
        return (await handle.getFile()).text();
    }""", path)


class NativePickerPage:
    def __init__(self, page):
        self.page = page

    def click(self, selector):
        assert selector == '#open-workspace'
        self.page.locator('#gate-open').click()

    def __getattr__(self, name):
        return getattr(self.page, name)


def offline_case(browser, native_helpers=None):
    native = native_helpers is not None
    context = browser.new_context(offline=native, service_workers='block', viewport={'width': 1360, 'height': 900})
    remote = []

    def route(request_route):
        url = request_route.request.url
        if not native and url == ORIGIN + '/':
            return request_route.fulfill(path=EDITOR, content_type='text/html; charset=utf-8')
        if not native and url.removeprefix(ORIGIN) in {'/manifest.webmanifest','/icons/knot-32.png','/icons/knot-180.png'}:
            return request_route.fulfill(path=SITE / url.removeprefix(ORIGIN).lstrip('/'))
        remote.append(url)
        request_route.abort()

    context.route(re.compile(r'^https?://'), route)
    # Keep the real FileSystemDirectoryHandle/read/write implementation. Substitute the
    # physical picker so the unattended test can grant an isolated OPFS fixture folder.
    if not native:
        context.add_init_script("""
        globalThis.fixtureFolder = navigator.storage.getDirectory().then(root=>root.getDirectoryHandle('unified-fixture',{create:true}));
        const nativePicker = globalThis.showDirectoryPicker;
        if(typeof nativePicker==='function')globalThis.showDirectoryPicker = async ()=>fixtureFolder;
        """)
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(EDITOR.as_uri() if native else ORIGIN + '/')
    assert page.evaluate("()=>isSecureContext&&typeof showDirectoryPicker==='function'")
    expect(page.locator('html')).to_have_attribute('data-storage', 'local')
    assert not page.locator('#drive-pilot').count()
    if native:
        assert page.locator('link[rel=manifest]').count() == 0
        assert page.locator('link[rel=icon]').get_attribute('href').startswith('data:image/png;')

    # A workspace written by the legacy folder editor has v3 metadata, separate Markdown
    # and binary attachments, and no completion entry. Opening must not rewrite it.
    data = page.evaluate("""()=>{
        const data=readSnapshot(boardSnapshot());
        const card={...data.tickets[0],id:'T-fixture',parent:null,project:'work',image:false};
        card.description='Legacy Markdown';
        card.start=KnotCompletion.date();
        card.due=card.start;
        card.state='未着手';
        card.attachments=[{id:'legacy',name:'reference.md',type:'text/markdown',size:9,data:'data:text/markdown;base64,UmVmZXJlbmNl'}];
        return {version:2,projects:{all:'All projects',work:'Fixture'},tickets:[card],dependencies:[],groups:[],references:[],collapsed:[]};
    }""")
    if native:
        fixture_root = Path(mkdtemp(prefix='unified-', dir=ROOT.parent / 'knot-native-tests'))
        content_path = 'tickets/T-fixture.md'
        asset_path = 'attachments/T-fixture/legacy.md'
        legacy = data['tickets'][0]
        for target, content in ((content_path,legacy.pop('description')),(asset_path,'Reference')):
            (fixture_root / target).parent.mkdir(parents=True, exist_ok=True)
            (fixture_root / target).write_text(content, encoding='utf-8')
        legacy['content_file'] = content_path
        legacy['attachments'][0].pop('data')
        legacy['attachments'][0]['file'] = asset_path
        data.update(format='knot-workspace', version=3, workspace_id='legacy-fixture', revision=1)
        (fixture_root / 'workspace.json').write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
        native_helpers.select_test_folder(NativePickerPage(page), fixture_root)
        native_helpers.allow_test_browser(browser,page)
    else:
        page.evaluate("""async data=>{
            const root=await fixtureFolder;
            await persistWorkspace(root,{id:'legacy-fixture',revision:0,hashes:new Map()},data);
        }""", data)
        page.locator('#gate-open').click()

    def read(path):
        return (fixture_root / path).read_text(encoding='utf-8') if native else file_text(page,path)

    def manifest_text():
        return json.loads(read('workspace.json'))

    await_save(page)
    manifest = manifest_text()
    card = manifest['tickets'][0]
    card_id = card['id']
    assert manifest['workspace_id'] == 'legacy-fixture' and manifest['revision'] == 1
    assert 'completion' not in card
    assert read(card['content_file']) == 'Legacy Markdown'
    assert read(card['attachments'][0]['file']) == 'Reference'

    page.locator('#tab-schedule').click()
    expect(page.locator('#panel-schedule')).to_be_visible()
    page.locator('#tab-tickets').click()
    page.evaluate('id=>selectTicket(id)', card_id)
    with page.expect_download() as pending:
        page.locator('[data-download=legacy]').click()
    assert Path(pending.value.path()).read_bytes() == b'Reference'
    page.get_by_role('button', name='reference.mdを読む').click()
    expect(page.get_by_role('dialog').filter(has_text='Reference')).to_be_visible()
    page.keyboard.press('Escape')
    page.locator('#attachment-input').set_input_files({'name': 'local.txt', 'mimeType': 'text/plain', 'buffer': b'attachment bytes'})
    page.wait_for_function("()=>getTicket(selectedId).attachments.some(a=>a.name==='local.txt')")
    page.locator('#detail-state').select_option(value='完了')
    await_save(page)
    completion = manifest_text()['tickets'][0]['completion']
    page.locator('#tab-today').click()
    expect(page.locator('#kd-finished')).to_have_text('1')
    page.locator('#tab-momentum').click()
    expect(page.locator('#panel-momentum')).to_be_visible()

    page.reload()
    if native:
        page.wait_for_function('()=>!!Workspace.recent')
        if page.evaluate("async()=>await Workspace.recent.queryPermission({mode:'readwrite'})!=='granted'"):
            page.locator('#gate-reconnect').click()
            native_helpers.allow_test_browser(browser,page)
    await_save(page)
    page.evaluate('id=>selectTicket(id)', card_id)
    page.locator('#detail-state').select_option(value='未着手')
    await_save(page)
    page.locator('#detail-state').select_option(value='完了')
    await_save(page)
    reloaded = manifest_text()['tickets'][0]
    assert reloaded['completion'] == completion
    added = next(asset for asset in reloaded['attachments'] if asset['name'] == 'local.txt')
    assert read(added['file']) == 'attachment bytes'

    page.locator('#workspace-menu summary').click()
    with page.expect_download() as exported:
        page.locator('#local-export').click()
    archive = json.loads(Path(exported.value.path()).read_bytes())
    assert archive['tickets'][0]['completion'] == completion
    assert next(a for a in archive['tickets'][0]['attachments'] if a['name']=='local.txt')['data'].startswith('data:text/plain;')
    # A portable Drive export uses the same explicit copy path without linking the stores.
    payload = {'format':'knot-drive-pilot-export','version':1,'workspace':'drive-fixture','revisions':[{
        'format':'knot-drive-pilot','version':1,'workspace':'drive-fixture','operation':'portable-head','parent':'root','document':archive}]}
    page.locator('#local-import-file').set_input_files({'name':'drive-fixture.json','mimeType':'application/json','buffer':json.dumps(payload).encode()})
    expect(page.locator('#edit-dialog')).to_be_visible()
    assert len(manifest_text()['tickets']) == 1
    page.locator('#edit-apply').click()
    await_save(page)
    imported = manifest_text()['tickets'][1]
    assert imported['id'] != card_id and imported['completion'] == completion
    copied_asset = next(asset for asset in imported['attachments'] if asset['name'] == 'local.txt')
    assert read(copied_asset['file']) == 'attachment bytes'
    assert page.evaluate("()=>KnotCompletion.projection(tickets,'all',KnotCompletion.date()).completed.length") == 1

    if native:
        (fixture_root / card['content_file']).write_text('Independent folder edit', encoding='utf-8')
    else:
        page.evaluate("""async id=>{
          const handle=await fileHandle(await fixtureFolder,`tickets/${id}.md`);
          const writer=await handle.createWritable();
          await writer.write('Independent folder edit');await writer.close();
        }""", card_id)
    page.evaluate("""id=>{
      mutate('Local fixture edit',()=>{getTicket(id).assignee='Pending local edit';});
    }""", card_id)
    page.wait_for_function("()=>Workspace.phase==='conflict'")
    assert read(card['content_file']) == 'Independent folder edit'
    assert page.evaluate("()=>JSON.parse(localStorage.getItem(Workspace.recoveryKey(Workspace.id))).document.tickets[0].assignee") == 'Pending local edit'
    if not native:
        page.locator('#workspace-menu summary').click()
        page.locator('#reopen-workspace').click()
        expect(page.locator('#edit-dialog')).to_be_visible()
        expect(page.locator('#edit-apply')).to_be_disabled()
        with page.expect_download() as recovery:
            page.locator('#export-local-draft').click()
        draft = json.loads(Path(recovery.value.path()).read_bytes())
        assert draft['tickets'][0]['assignee'] == 'Pending local edit'
        expect(page.locator('#edit-dialog')).to_be_visible()
    assert remote == [], remote
    assert errors == [], errors
    context.close()
    medium = 'offline file URL and physical folder' if native else 'isolated native folder API fixture'
    print(f'PASS: {medium}, legacy v3 read, four views, completion and reopen, attachment read/write, reviewed copy, conflict preservation, zero external requests.')


def hosted_case(browser):
    context = browser.new_context(service_workers='block')
    context.add_init_script("""
        if(typeof showDirectoryPicker==='function')globalThis.showDirectoryPicker=async()=>
            (await navigator.storage.getDirectory()).getDirectoryHandle('new-local',{create:true});
    """)
    auth = []
    unexpected = []

    def route(request_route):
        request = request_route.request
        url = urlsplit(request.url)
        if url.netloc == urlsplit(ORIGIN).netloc:
            if url.path == '/':
                return request_route.fulfill(path=EDITOR, content_type='text/html; charset=utf-8')
            if url.path == '/auth/session':
                auth.append(request.post_data_json)
                return request_route.fulfill(status=401, json={'error': 'No fixture session'})
            if url.path in {'/manifest.webmanifest','/icons/knot-32.png','/icons/knot-180.png'}:
                return request_route.fulfill(path=SITE / url.path.lstrip('/'))
        unexpected.append(request.url)
        request_route.abort()

    context.route('**/*', route)
    local = context.new_page()
    local.goto(ORIGIN + '/')
    expect(local.locator('html')).to_have_attribute('data-storage', 'local')
    assert auth == [] and not local.locator('#drive-pilot').count()
    assert local.locator('link[rel=manifest]').get_attribute('href') == './manifest.webmanifest'
    local.locator('#gate-open').click()
    expect(local.locator('#edit-dialog')).to_be_visible()
    local.locator('#edit-apply').click()
    await_save(local)
    assert local.evaluate("()=>Workspace.id.startsWith('WS-')&&Workspace.revision===1")
    local.locator('#workspace-menu summary').click()
    with context.expect_page() as opened:
        local.locator('#local-drive').click()
    drive = opened.value
    expect(drive.locator('html')).to_have_attribute('data-storage', 'drive')
    expect(drive.locator('#drive-connect')).to_be_enabled()
    assert auth == [{}], auth
    expect(local.locator('html')).to_have_attribute('data-storage', 'local')
    assert not local.is_closed()
    local.reload()
    expect(local.locator('html')).to_have_attribute('data-storage','local')
    await_save(local)
    assert auth == [{}], auth
    assert unexpected == [], unexpected
    context.close()
    print('PASS: hosted local creation and reopening need no auth, and explicit Drive selection resumes the Drive flow in its own tab.')


def scan_distributable():
    source = EDITOR.read_text(encoding='utf-8')
    patterns = (
        r'(?i)(?:[a-z]:[/\\](?:users|workspace)|/mnt/[a-z]/|file:///)',
        r'(?i)https?://[^\s\x22\x27`<>]*(?:\.ts\.net|\.local|localhost)',
        r'GOCSPX-[\w-]+|gh[pousr]_[a-zA-Z0-9]{25,}|AIza[\w-]{35}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|ya29\.[\w-]+',
        r'Bearer [A-Za-z0-9._-]{16,}',
        r'[\w.+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',
    )
    assert not any(re.search(pattern, source) for pattern in patterns), 'Review possible private data in the HTML.'
    print('PASS: no embedded secrets, email addresses, local paths or private hostnames found by the distributable scan.')


def file_shell_case(browser):
    context = browser.new_context(offline=True, service_workers='block')
    page = context.new_page()
    errors, outgoing = [], []
    page.on('pageerror',lambda error: errors.append(str(error)))
    page.on('request',lambda request: outgoing.append(request.url) if request.url.startswith(('http:','https:')) else None)
    page.goto(EDITOR.as_uri())
    expect(page.locator('html')).to_have_attribute('data-storage', 'local')
    expect(page.locator('#gate-open')).to_be_enabled()
    assert page.locator('link[rel=manifest]').count() == 0
    assert page.locator('link[rel=icon]').get_attribute('href').startswith('data:image/png;')
    assert not page.locator('#drive-pilot').count()
    assert not errors and not outgoing, (errors,outgoing)
    context.close()
    print('PASS: the downloaded HTML opens offline with a local folder picker and no network requests.')


if __name__ == '__main__':
    scan_distributable()
    with sync_playwright() as playwright:
        if '--native' in sys.argv:
            # Reuse the isolated Windows picker harness from the legacy edition.
            sys.path.insert(0, str(ROOT.parent / 'ticket-tool-prototype'))
            import test_native_workspace as native
            browser = playwright.chromium.launch(channel='msedge',headless=False,args=['--window-position=60,60','--window-size=1200,900'])
            offline_case(browser,native)
        else:
            browser = playwright.chromium.launch(channel='chrome' if '--chrome' in sys.argv else 'msedge')
            file_shell_case(browser)
            offline_case(browser)
            hosted_case(browser)

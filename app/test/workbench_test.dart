import 'package:flutter_test/flutter_test.dart';
import 'package:scp_talk/services/web_bridge.dart';
import 'package:scp_talk/ui/web_nav_policy.dart';
import 'package:scp_talk/ui/workbench_items.dart';

/// Mirrors the server's validNextPath (server/internal/api/web_auth.go).
bool validNextPath(String p) =>
    p.length <= 200 && p.startsWith('/') && !p.startsWith('//') && !RegExp(r'[\\\r\n\t #]').hasMatch(p) && !p.startsWith('/api/');

void main() {
  final origin = Uri.parse('http://localhost:8088');
  WebNavDecision nav(String url) => decideWebNav(Uri.parse(url), origin);

  group('decideWebNav', () {
    test('same-site module pages stay in the web view', () {
      expect(nav('http://localhost:8088/tasks?embed=1').action, WebNavAction.allow);
      expect(nav('http://localhost:8088/handoff').action, WebNavAction.allow);
    });
    test('the web login page means the app must sign in again', () {
      expect(nav('http://localhost:8088/login?next=%2Ftasks').action, WebNavAction.relogin);
    });
    test('chats open natively', () {
      final d = nav('http://localhost:8088/chats/c1');
      expect(d.action, WebNavAction.openChat);
      expect(d.id, 'c1');
    });
    test('meetings open in the browser', () {
      final d = nav('http://localhost:8088/meet/m9');
      expect(d.action, WebNavAction.openMeeting);
      expect(d.id, 'm9');
    });
    test('other sites and ports leave the app', () {
      expect(nav('http://localhost:9999/tasks').action, WebNavAction.external);
      expect(nav('https://example.com/').action, WebNavAction.external);
      expect(nav('https://localhost:8088/tasks').action, WebNavAction.external);
    });
    test('the chat list itself is not a chat id', () {
      expect(nav('http://localhost:8088/chats').action, WebNavAction.allow);
    });
    test('blob and data urls (downloads, previews) stay in place', () {
      expect(nav('blob:http://localhost:8088/abc').action, WebNavAction.allow);
      expect(nav('about:blank').action, WebNavAction.allow);
    });
  });

  group('workbenchItems', () {
    test('members see nine apps, no organization admin', () {
      final items = workbenchItems(isAdmin: false);
      expect(items.length, 9);
      expect(items.map((i) => i.path), isNot(contains('/org')));
    });
    test('admins also get the organization page, in order', () {
      final items = workbenchItems(isAdmin: true);
      expect(items.map((i) => i.path).toList(), ['/announcements', '/approvals', '/attendance', '/tasks', '/forms', null, '/drive', '/docs', '/wiki', '/org']);
      expect(items.map((i) => i.label).toList(), ['ประกาศ', 'อนุมัติ', 'ลงเวลา', 'งาน', 'ฟอร์ม', 'ประชุม', 'ไฟล์', 'เอกสาร', 'คลังความรู้', 'องค์กร']);
      expect(items.map((i) => i.section).toSet().toList(), ['งานสำนักงาน', 'เอกสารและความรู้', 'จัดการ']);
    });
  });

  group('embedPath', () {
    test('adds the embed flag and organization', () {
      expect(embedPath('/drive', 'o 1'), '/drive?embed=1&org=o%201');
      expect(embedPath('/drive', null), '/drive?embed=1');
    });
    test('keeps a query the page already has', () {
      expect(embedPath('/announcements?open=a1', 'o1'), '/announcements?open=a1&embed=1&org=o1');
      expect(validNextPath(embedPath('/announcements?open=a1', 'o1')), isTrue);
    });
    test('always passes the server handoff rule', () {
      for (final i in workbenchItems(isAdmin: true).where((i) => i.path != null)) {
        expect(validNextPath(embedPath(i.path!, '01JABCDEFGHJKMNPQRSTVWXYZ0')), isTrue, reason: i.path);
      }
    });
  });

  test('login_redirect_relogin_once', () {
    final g = ReloginGuard();
    expect(g.tryRelogin(), isTrue);
    expect(g.tryRelogin(), isFalse);
    g.reset();
    expect(g.tryRelogin(), isTrue);
  });

  group('WebBridge', () {
    late List<String> asked;
    late WebBridge bridge;
    setUp(() {
      asked = [];
      bridge = WebBridge((next) async {
        asked.add(next);
        return Uri.parse('http://localhost:8088/handoff#code=c${asked.length}');
      });
    });

    test('first open signs in through a one-time handoff', () async {
      final u = await bridge.entryUrl('/tasks?embed=1');
      expect(asked, ['/tasks?embed=1']);
      expect(u.toString(), 'http://localhost:8088/handoff#code=c1');
      expect(bridge.origin, Uri.parse('http://localhost:8088'));
    });
    test('later opens reuse the web session', () async {
      await bridge.entryUrl('/tasks?embed=1');
      final u = await bridge.entryUrl('/drive?embed=1&org=o1');
      expect(asked.length, 1);
      expect(u.toString(), 'http://localhost:8088/drive?embed=1&org=o1');
    });
    test('forceHandoff signs in again; reset forgets the site', () async {
      await bridge.entryUrl('/tasks?embed=1');
      await bridge.entryUrl('/tasks?embed=1', forceHandoff: true);
      expect(asked.length, 2);
      bridge.reset();
      expect(bridge.origin, isNull);
      await bridge.entryUrl('/docs?embed=1');
      expect(asked.length, 3);
    });
  });
}

import 'package:flutter/foundation.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:http/http.dart' as http;

/// Single sign-on from the app into the SCP Talk website shown inside the app.
///
/// The first page opened after the app starts goes through a one-time handoff
/// link (the web turns it into its own session cookie). Later pages load
/// directly and reuse that cookie in the web view.
class WebBridge {
  WebBridge(this._handoff);

  final Future<Uri> Function(String next) _handoff;
  Uri? _origin;

  /// The website's origin, learned from the first handoff link.
  Uri? get origin => _origin;

  Future<Uri> entryUrl(String next, {bool forceHandoff = false}) async {
    final o = _origin;
    if (o != null && !forceHandoff) return o.resolve(next);
    final link = await _handoff(next);
    _origin = Uri(scheme: link.scheme, host: link.host, port: link.port);
    return link;
  }

  /// Forget the website (another account or organization signs in next).
  void reset() => _origin = null;

  /// Ends the web session on the server and wipes the web view's cookies and
  /// storage, so the next account never sees this one's pages.
  Future<void> signOut() async {
    final o = _origin;
    reset();
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    try {
      if (o != null) {
        final url = WebUri.uri(o);
        final cookies = await CookieManager.instance().getCookies(url: url);
        final refresh = cookies.where((c) => c.name == 'scp_refresh').map((c) => '${c.name}=${c.value}').join('; ');
        if (refresh.isNotEmpty) {
          await http
              .post(o.resolve('/api/v1/auth/web/logout'), headers: {'X-SCP-Web': '1', 'Cookie': refresh})
              .timeout(const Duration(seconds: 5));
        }
      }
    } catch (_) {
      // Offline: the cookie is still deleted below and the session expires.
    }
    await CookieManager.instance().deleteAllCookies();
    await WebStorageManager.instance().deleteAllData();
  }
}

/// Where a link clicked inside an embedded web module should go.
enum WebNavAction { allow, openChat, openMeeting, relogin, external }

class WebNavDecision {
  final WebNavAction action;
  final String? id;
  const WebNavDecision(this.action, [this.id]);
}

/// Pages of the SCP Talk website stay in the web view; chats open natively,
/// meetings in the browser, other sites outside the app. The web's login page
/// means the web session is gone and the app should sign in again.
WebNavDecision decideWebNav(Uri target, Uri webOrigin) {
  if (target.scheme == 'about' || target.scheme == 'blob' || target.scheme == 'data') {
    return const WebNavDecision(WebNavAction.allow);
  }
  if (target.scheme != webOrigin.scheme || target.host != webOrigin.host || target.port != webOrigin.port) {
    return const WebNavDecision(WebNavAction.external);
  }
  final seg = target.pathSegments.where((s) => s.isNotEmpty).toList();
  if (seg.length == 1 && seg[0] == 'login') return const WebNavDecision(WebNavAction.relogin);
  if (seg.length == 2 && seg[0] == 'chats') return WebNavDecision(WebNavAction.openChat, seg[1]);
  if (seg.length == 2 && seg[0] == 'meet') return WebNavDecision(WebNavAction.openMeeting, seg[1]);
  return const WebNavDecision(WebNavAction.allow);
}

/// Allows one automatic re-sign-in until a page loads, so an expired web
/// session recovers without the app looping on a broken handoff.
class ReloginGuard {
  bool _used = false;

  bool tryRelogin() {
    if (_used) return false;
    _used = true;
    return true;
  }

  void reset() => _used = false;
}

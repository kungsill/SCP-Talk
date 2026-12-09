import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../state/app_state.dart';
import 'chat_page.dart';
import 'theme.dart';
import 'web_nav_policy.dart';

/// Web views are embedded on Android; elsewhere pages open in the browser.
bool get embedsWeb => !kIsWeb && (defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS);

/// Opens a website page from the app: inside the app on Android, otherwise in
/// the default browser, signed in through the one-time handoff link.
Future<void> openWebModule(BuildContext context, {required String title, required String path}) async {
  if (embedsWeb) {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => WebModulePage(title: title, path: path)));
    return;
  }
  await openInBrowser(context, path.replaceFirst(RegExp(r'\?embed=1(&|$)'), '?').replaceFirst(RegExp(r'\?$'), ''));
}

Future<void> openInBrowser(BuildContext context, String path) async {
  try {
    final uri = await context.read<AppState>().api.webHandoff(path);
    if (!['https', 'http'].contains(uri.scheme)) throw 'ลิงก์ไม่ถูกต้อง';
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && context.mounted) showError(context, 'เปิดเบราว์เซอร์ไม่สำเร็จ');
  } catch (e) {
    if (context.mounted) showError(context, e);
  }
}

/// A full-screen website module (approvals, attendance, …) with the app's own
/// title bar, like DingTalk's workbench apps.
class WebModulePage extends StatefulWidget {
  final String title;
  final String path;
  const WebModulePage({super.key, required this.title, required this.path});

  @override
  State<WebModulePage> createState() => _WebModulePageState();
}

class _WebModulePageState extends State<WebModulePage> {
  final _view = GlobalKey<ScpWebViewState>();

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(
          title: Text(widget.title),
          actions: [IconButton(tooltip: 'รีเฟรช', icon: const Icon(Icons.refresh), onPressed: () => _view.currentState?.reload())],
        ),
        body: ScpWebView(key: _view, path: widget.path, closeOnBack: true),
      );
}

/// The embedded website. [path] is the first page (already with ?embed=1).
class ScpWebView extends StatefulWidget {
  final String path;

  /// When there is no web history left, Android back closes the page.
  final bool closeOnBack;

  /// The call screen: may use the microphone and camera (after Android asks).
  final bool media;

  /// Called instead of opening the chat when the page goes back to /chats
  /// (the call screen does this when a call ends).
  final VoidCallback? onLeavePage;
  const ScpWebView({super.key, required this.path, this.closeOnBack = false, this.media = false, this.onLeavePage});

  @override
  State<ScpWebView> createState() => ScpWebViewState();
}

class ScpWebViewState extends State<ScpWebView> {
  InAppWebViewController? _c;
  final _guard = ReloginGuard();
  Uri? _start;
  String? _error;
  int _progress = 0;

  @override
  void initState() {
    super.initState();
    _begin();
  }

  @override
  void didUpdateWidget(ScpWebView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.path != widget.path) load(widget.path);
  }

  Future<void> _begin({bool force = false}) async {
    try {
      final u = await context.read<AppState>().webBridge.entryUrl(widget.path, forceHandoff: force);
      if (!mounted) return;
      setState(() {
        _error = null;
        _start = u;
      });
      await _c?.loadUrl(urlRequest: URLRequest(url: WebUri.uri(u)));
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  /// Shows another page in the same view (e.g. the Docs tab switching section).
  Future<void> load(String path) async {
    final u = await context.read<AppState>().webBridge.entryUrl(path);
    await _c?.loadUrl(urlRequest: URLRequest(url: WebUri.uri(u)));
  }

  Future<void> reload() async {
    if (_error != null || _c == null) return _retry();
    await _c!.reload();
  }

  Future<void> _retry() async {
    _guard.reset();
    setState(() => _error = null);
    await _begin(force: true);
  }

  Uri? get _origin => context.read<AppState>().webBridge.origin;

  /// Applies the navigation policy. Returns true when the web view may show [url].
  Future<bool> _route(Uri url) async {
    final origin = _origin;
    if (origin == null) return true;
    if (widget.onLeavePage != null && url.path.startsWith('/chats')) {
      widget.onLeavePage!();
      return false;
    }
    final d = decideWebNav(url, origin);
    switch (d.action) {
      case WebNavAction.allow:
        return true;
      case WebNavAction.relogin:
        if (_guard.tryRelogin()) {
          await _begin(force: true);
        } else if (mounted) {
          setState(() => _error = 'เข้าสู่ระบบหน้าเว็บไม่สำเร็จ');
        }
        return false;
      case WebNavAction.openChat:
        if (mounted) unawaited(Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChatPage(conversationId: d.id!))));
        return false;
      case WebNavAction.openMeeting:
        if (mounted) await openInBrowser(context, '/meet/${d.id}');
        return false;
      case WebNavAction.external:
        if (['http', 'https', 'mailto', 'tel'].contains(url.scheme)) await launchUrl(url, mode: LaunchMode.externalApplication);
        return false;
    }
  }

  Future<void> _download(List<dynamic> args) async {
    try {
      final name = p.basename('${args[0]}'.replaceAll('\\', '/'));
      final bytes = base64Decode('${args[2]}');
      final dir = Directory(p.join((await getTemporaryDirectory()).path, 'downloads'));
      await dir.create(recursive: true);
      final file = File(p.join(dir.path, name.isEmpty || name == '.' || name == '..' ? 'file' : name));
      await file.writeAsBytes(bytes, flush: true);
      final r = await OpenFilex.open(file.path, type: '${args[1]}');
      if (r.type != ResultType.done && mounted) showError(context, 'บันทึก $name แล้ว แต่ไม่มีแอปที่เปิดไฟล์นี้ได้');
    } catch (e) {
      if (mounted) showError(context, 'บันทึกไฟล์ไม่สำเร็จ: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.cloud_off, size: 48),
            const SizedBox(height: 12),
            const Text('เปิดหน้านี้ไม่สำเร็จ', style: TextStyle(fontWeight: FontWeight.bold)),
            const SizedBox(height: 4),
            Text(_error!, textAlign: TextAlign.center),
            const SizedBox(height: 16),
            FilledButton.icon(onPressed: _retry, icon: const Icon(Icons.refresh), label: const Text('ลองใหม่')),
          ]),
        ),
      );
    }
    final start = _start;
    if (start == null) return const Center(child: CircularProgressIndicator());
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final nav = Navigator.of(context);
        if (await _c?.canGoBack() == true) {
          await _c!.goBack();
        } else if (widget.closeOnBack) {
          nav.pop();
        }
      },
      child: Stack(children: [
        InAppWebView(
          initialUrlRequest: URLRequest(url: WebUri.uri(start)),
          initialSettings: InAppWebViewSettings(
            useShouldOverrideUrlLoading: true,
            useHybridComposition: true,
            geolocationEnabled: true,
            mediaPlaybackRequiresUserGesture: !widget.media,
            allowsInlineMediaPlayback: true, // iPhone: video calls play in the page, not full screen
            supportMultipleWindows: false,
            javaScriptCanOpenWindowsAutomatically: false,
            allowFileAccessFromFileURLs: false,
            allowUniversalAccessFromFileURLs: false,
          ),
          onWebViewCreated: (c) {
            _c = c;
            c.addJavaScriptHandler(handlerName: 'scpDownload', callback: (args) => _download(args));
          },
          shouldOverrideUrlLoading: (c, action) async {
            final url = action.request.url;
            if (url == null || !action.isForMainFrame) return NavigationActionPolicy.ALLOW;
            return await _route(url) ? NavigationActionPolicy.ALLOW : NavigationActionPolicy.CANCEL;
          },
          // In-page navigation (React Router) does not reach shouldOverrideUrlLoading.
          onUpdateVisitedHistory: (c, url, isReload) async {
            if (url == null) return;
            final path = url.path;
            if (!await _route(url) && path != '/login' && await c.canGoBack()) await c.goBack();
          },
          onLoadStop: (c, url) {
            final path = url?.path ?? '';
            if (path != '/login' && path != '/handoff') _guard.reset();
          },
          onProgressChanged: (c, v) => setState(() => _progress = v),
          onReceivedError: (c, req, err) {
            if (req.isForMainFrame == true && mounted) setState(() => _error = err.description);
          },
          onGeolocationPermissionsShowPrompt: (c, origin) async {
            final ok = await Permission.locationWhenInUse.request().isGranted;
            return GeolocationPermissionShowPromptResponse(origin: origin, allow: ok, retain: false);
          },
          // Only the call screen may use the microphone and camera; meetings run in the browser.
          onPermissionRequest: (c, req) async {
            if (!widget.media) return PermissionResponse(resources: req.resources, action: PermissionResponseAction.DENY);
            final granted = <PermissionResourceType>[];
            for (final r in req.resources) {
              if (r == PermissionResourceType.MICROPHONE && await Permission.microphone.request().isGranted) granted.add(r);
              if (r == PermissionResourceType.CAMERA && await Permission.camera.request().isGranted) granted.add(r);
              // iPhone asks for both at once.
              if (r == PermissionResourceType.CAMERA_AND_MICROPHONE && await Permission.microphone.request().isGranted && await Permission.camera.request().isGranted) granted.add(r);
            }
            return PermissionResponse(resources: granted, action: granted.isEmpty ? PermissionResponseAction.DENY : PermissionResponseAction.GRANT);
          },
        ),
        if (_progress < 100) LinearProgressIndicator(value: _progress / 100),
      ]),
    );
  }
}

import 'dart:io';

import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:open_filex/open_filex.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';

import '../services/app_update.dart';

/// What the update prompt needs; tests pass fakes.
class Updater {
  final Future<AppRelease?> Function() fetch;
  final Future<int> Function() currentBuild;
  final Future<void> Function(AppRelease r, void Function(double progress) onProgress) install;
  const Updater({required this.fetch, required this.currentBuild, required this.install});

  /// Real wiring: the SCP server's release, this build's number, and the
  /// Android package installer.
  factory Updater.forApi(ScpApi api) => Updater(
        fetch: () async => AppRelease.fromJson(await api.androidRelease()),
        currentBuild: () async => int.tryParse((await PackageInfo.fromPlatform()).buildNumber) ?? 0,
        install: (r, onProgress) async {
          final dest = File('${(await getTemporaryDirectory()).path}/scp-talk-update.apk');
          final client = http.Client();
          try {
            await downloadVerified(client, api.uri(r.url), r.sha256, dest, onProgress: (got, total) {
              final size = total > 0 ? total : r.size;
              if (size > 0) onProgress(got / size);
            });
          } finally {
            client.close();
          }
          final res = await OpenFilex.open(dest.path, type: 'application/vnd.android.package-archive');
          if (res.type != ResultType.done) throw UpdateFailed('เปิดตัวติดตั้งไม่ได้: ${res.message}');
        },
      );
}

/// Asks the server for a newer build and offers it. At startup ([manual]
/// false) it stays silent unless there is something to install.
Future<void> checkForUpdate(BuildContext context, Updater u, {bool manual = false}) async {
  final messenger = ScaffoldMessenger.maybeOf(context);
  void say(String m) => messenger?.showSnackBar(SnackBar(content: Text(m)));
  AppRelease? r;
  int build;
  try {
    r = await u.fetch();
    build = await u.currentBuild();
  } catch (_) {
    if (manual) say('ตรวจสอบอัปเดตไม่ได้ ลองใหม่ภายหลัง');
    return;
  }
  if (r == null || !r.newerThan(build)) {
    if (manual) say('ใช้รุ่นล่าสุดแล้ว');
    return;
  }
  if (!context.mounted) return;
  final release = r;
  final mb = release.size > 0 ? ' · ${(release.size / (1024 * 1024)).toStringAsFixed(0)} MB' : '';
  final go = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('มีรุ่นใหม่'),
      content: Text(['รุ่น ${release.versionName} (${release.versionCode})$mb', if (release.notes.isNotEmpty) release.notes].join('\n\n')),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('ภายหลัง')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('อัปเดต')),
      ],
    ),
  );
  if (go != true || !context.mounted) return;
  final progress = ValueNotifier<double?>(null);
  final nav = Navigator.of(context);
  showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => PopScope(
      canPop: false,
      child: AlertDialog(
        title: const Text('กำลังดาวน์โหลด'),
        content: ValueListenableBuilder<double?>(valueListenable: progress, builder: (_, v, _) => LinearProgressIndicator(value: v)),
      ),
    ),
  );
  try {
    await u.install(release, (v) => progress.value = v.clamp(0, 1));
    nav.pop();
  } catch (e) {
    nav.pop();
    say(e is UpdateFailed ? e.message : 'อัปเดตไม่สำเร็จ ลองใหม่อีกครั้ง');
  } finally {
    progress.dispose();
  }
}

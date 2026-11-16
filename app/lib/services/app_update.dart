import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;

/// A build the SCP server offers for download (GET /api/v1/app/android).
class AppRelease {
  final int versionCode;
  final String versionName;
  final String sha256;
  final int size;
  final String notes;
  final String url;
  const AppRelease({required this.versionCode, required this.versionName, required this.sha256, required this.size, required this.notes, required this.url});

  static AppRelease? fromJson(Map<String, dynamic>? j) {
    if (j == null || j['versionCode'] is! num || j['sha256'] is! String || j['url'] is! String) return null;
    return AppRelease(
      versionCode: (j['versionCode'] as num).toInt(),
      versionName: (j['versionName'] as String?) ?? '',
      sha256: (j['sha256'] as String).toLowerCase(),
      size: (j['size'] as num?)?.toInt() ?? 0,
      notes: (j['notes'] as String?) ?? '',
      url: j['url'] as String,
    );
  }

  bool newerThan(int build) => versionCode > build;
}

class UpdateFailed implements Exception {
  final String message;
  UpdateFailed(this.message);
  @override
  String toString() => message;
}

/// Downloads [u] into [dest] and keeps it only if its SHA-256 is [sha256].
Future<File> downloadVerified(http.Client c, Uri u, String sha256Hex, File dest, {void Function(int got, int total)? onProgress}) async {
  final resp = await c.send(http.Request('GET', u));
  if (resp.statusCode != 200) {
    await resp.stream.drain<void>();
    throw UpdateFailed('ดาวน์โหลดไม่สำเร็จ (${resp.statusCode})');
  }
  final total = resp.contentLength ?? 0;
  final sink = dest.openWrite();
  final hash = AccumulatorSink<Digest>();
  final hasher = sha256.startChunkedConversion(hash);
  var got = 0;
  try {
    await for (final chunk in resp.stream) {
      sink.add(chunk);
      hasher.add(chunk);
      got += chunk.length;
      onProgress?.call(got, total);
    }
  } catch (_) {
    await sink.close();
    if (dest.existsSync()) dest.deleteSync();
    throw UpdateFailed('ดาวน์โหลดไม่สำเร็จ');
  }
  await sink.close();
  hasher.close();
  if (hash.events.single.toString() != sha256Hex.toLowerCase()) {
    if (dest.existsSync()) dest.deleteSync();
    throw UpdateFailed('ไฟล์ไม่ถูกต้อง ลองใหม่อีกครั้ง');
  }
  return dest;
}

/// Minimal sink that collects the digest from a chunked conversion.
class AccumulatorSink<T> implements Sink<T> {
  final events = <T>[];
  @override
  void add(T event) => events.add(event);
  @override
  void close() {}
}

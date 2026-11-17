import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/painting.dart';
import 'package:path_provider/path_provider.dart';

/// Profile pictures, fetched once per picture id and kept in memory and in the
/// app's private cache folder (a new picture gets a new id, so nothing goes stale).
class AvatarPhotos {
  /// Downloads someone's picture; AppState points this at the signed-in API.
  static Future<List<int>> Function(String userId)? fetch;

  static final Map<String, Future<Uint8List?>> _loading = {};
  static final Map<String, Uint8List> _ready = {};

  /// The picture if it is already loaded, for drawing without a flicker.
  static Uint8List? peek(String fileId) => _ready[fileId];

  static Future<Uint8List?> load(String userId, String fileId) => _loading.putIfAbsent(fileId, () async {
        final cached = await _disk(fileId);
        if (cached != null && await cached.exists()) {
          try {
            return _ready[fileId] = await cached.readAsBytes();
          } catch (_) {}
        }
        final f = fetch;
        if (f == null) return null;
        try {
          final bytes = Uint8List.fromList(await f(userId));
          _ready[fileId] = bytes;
          if (cached != null) {
            try {
              await cached.parent.create(recursive: true);
              await cached.writeAsBytes(bytes);
            } catch (_) {}
          }
          return bytes;
        } catch (_) {
          _loading.remove(fileId); // try again next time (offline, or not shared yet)
          return null;
        }
      });

  static Future<File?> _disk(String fileId) async {
    if (!RegExp(r'^[A-Za-z0-9-]+$').hasMatch(fileId)) return null;
    try {
      return File('${(await getApplicationCacheDirectory()).path}/avatars/$fileId');
    } catch (_) {
      return null; // no cache folder (tests)
    }
  }

  /// Forget everything in memory, e.g. on sign-out.
  static void reset() {
    _loading.clear();
    _ready.clear();
  }
}

/// Avatar edge in pixels after [squarePhoto].
const avatarPx = 320;

/// The centre square of a photo, shrunk to at most [avatarPx], as PNG.
/// Flutter's decoder applies the camera's rotation, like the gallery does.
Future<Uint8List> squarePhoto(Uint8List photo) async {
  final codec = await ui.instantiateImageCodec(photo);
  final src = (await codec.getNextFrame()).image;
  final side = src.width < src.height ? src.width : src.height;
  final out = side < avatarPx ? side : avatarPx;
  final rec = ui.PictureRecorder();
  final canvas = ui.Canvas(rec);
  canvas.drawRect(ui.Rect.fromLTWH(0, 0, out.toDouble(), out.toDouble()), ui.Paint()..color = const ui.Color(0xFFFFFFFF));
  canvas.drawImageRect(
    src,
    ui.Rect.fromLTWH((src.width - side) / 2, (src.height - side) / 2, side.toDouble(), side.toDouble()),
    ui.Rect.fromLTWH(0, 0, out.toDouble(), out.toDouble()),
    ui.Paint()..filterQuality = FilterQuality.high,
  );
  final img = await rec.endRecording().toImage(out, out);
  final data = await img.toByteData(format: ui.ImageByteFormat.png);
  src.dispose();
  img.dispose();
  return data!.buffer.asUint8List();
}

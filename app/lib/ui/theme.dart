import 'dart:typed_data';

import 'package:flutter/material.dart';

import 'avatar_photos.dart';

/// Brand colours taken from the โรงพยาบาลสีชมพู logo.
class Brand {
  static const pink = Color(0xFFE5489B);
  static const cyan = Color(0xFF17C0E3);
  static const green = Color(0xFF7ACF6E);
  static const ink = Color(0xFF2B2B33);
}

ThemeData buildTheme(Brightness b) {
  final scheme = ColorScheme.fromSeed(seedColor: Brand.pink, brightness: b, primary: b == Brightness.light ? Brand.pink : const Color(0xFFFF8CC6), secondary: Brand.cyan, tertiary: Brand.green);
  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    fontFamilyFallback: const ['Leelawadee UI', 'Tahoma', 'Noto Sans Thai', 'sans-serif'],
    appBarTheme: AppBarTheme(backgroundColor: scheme.surface, foregroundColor: scheme.onSurface, elevation: 0, scrolledUnderElevation: 1),
    inputDecorationTheme: const InputDecorationTheme(border: OutlineInputBorder(), isDense: true),
    listTileTheme: const ListTileThemeData(contentPadding: EdgeInsets.symmetric(horizontal: 16)),
  );
}

Color avatarColor(String seed) {
  const palette = [Brand.pink, Brand.cyan, Brand.green, Color(0xFF9B6BDF), Color(0xFFF2994A), Color(0xFF2F80ED)];
  var h = 0;
  for (final c in seed.codeUnits) {
    h = (h * 31 + c) & 0x7fffffff;
  }
  return palette[h % palette.length];
}

// Thai titles that start many names (longest first, so นางสาว wins over นาง).
const _titles = ['ทพญ.', 'นางสาว', 'น.ส.', 'นพ.', 'พญ.', 'ทพ.', 'ภก.', 'ภญ.', 'ดร.', 'ผศ.', 'รศ.', 'ศ.', 'นาย', 'นาง'];

/// Two letters for an avatar, skipping a title such as นพ. or นางสาว (unless that is the whole name).
String avatarInitials(String name) {
  var t = name.trim();
  for (final title in _titles) {
    if (t.startsWith(title) && t.substring(title.length).trim().isNotEmpty) {
      t = t.substring(title.length).trim();
      break;
    }
  }
  if (t.isEmpty) return '?';
  return String.fromCharCodes(t.runes.take(2));
}

class Avatar extends StatelessWidget {
  final String name;
  /// The person's user id (or the room id for groups); picks the colour and loads the photo.
  final String seed;
  final double size;
  final bool online;
  final bool group;
  /// Profile picture file id; null shows the initials.
  final String? photo;
  const Avatar({super.key, required this.name, required this.seed, this.size = 40, this.online = false, this.group = false, this.photo});

  @override
  Widget build(BuildContext context) {
    final initials = group ? (name.trim().isEmpty ? '?' : String.fromCharCode(name.trim().runes.first)) : avatarInitials(name);
    final letters = CircleAvatar(
      radius: size / 2,
      backgroundColor: avatarColor(seed),
      child: group
          ? Icon(Icons.groups, color: Colors.white, size: size * 0.55)
          : Text(initials, style: TextStyle(color: Colors.white, fontWeight: FontWeight.w600, fontSize: size * 0.36)),
    );
    final id = group ? null : photo;
    return SizedBox(
      width: size,
      height: size,
      child: Stack(children: [
        if (id == null)
          letters
        else
          FutureBuilder<Uint8List?>(
            key: ValueKey(id),
            initialData: AvatarPhotos.peek(id),
            future: AvatarPhotos.load(seed, id),
            builder: (_, snap) => snap.data == null
                ? letters
                : ClipOval(child: Image.memory(snap.data!, width: size, height: size, fit: BoxFit.cover, gaplessPlayback: true, errorBuilder: (_, __, ___) => letters)),
          ),
        if (online)
          Positioned(
            right: 0,
            bottom: 0,
            child: Container(
              width: size * 0.28,
              height: size * 0.28,
              decoration: BoxDecoration(color: Brand.green, shape: BoxShape.circle, border: Border.all(color: Theme.of(context).colorScheme.surface, width: 2)),
            ),
          ),
      ]),
    );
  }
}

String formatBytes(int b) {
  if (b < 1024) return '$b B';
  if (b < 1024 * 1024) return '${(b / 1024).toStringAsFixed(1)} KB';
  if (b < 1024 * 1024 * 1024) return '${(b / 1024 / 1024).toStringAsFixed(1)} MB';
  return '${(b / 1024 / 1024 / 1024).toStringAsFixed(2)} GB';
}

void showError(BuildContext context, Object e) {
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e'), backgroundColor: Theme.of(context).colorScheme.error));
}

void showInfo(BuildContext context, String msg) {
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
}

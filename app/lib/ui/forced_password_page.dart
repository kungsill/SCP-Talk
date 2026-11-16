import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';

/// First login with the temporary staff password: the user sets their own
/// password before anything else in the app opens.
class ForcedPasswordPage extends StatefulWidget {
  const ForcedPasswordPage({super.key});
  @override
  State<ForcedPasswordPage> createState() => _ForcedPasswordPageState();
}

class _ForcedPasswordPageState extends State<ForcedPasswordPage> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  String? _problem() {
    final n = _next.text;
    if (n.runes.length < 8) return 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร';
    if (!RegExp(r'[0-9]').hasMatch(n) || !RegExp(r'[^0-9\s]').hasMatch(n)) return 'รหัสผ่านต้องมีทั้งตัวอักษรและตัวเลข';
    if (n == _current.text) return 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเริ่มต้น';
    if (n != _confirm.text) return 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน';
    return null;
  }

  Future<void> _save() async {
    final p = _problem();
    setState(() => _error = p);
    if (p != null) return;
    setState(() => _busy = true);
    try {
      await context.read<AppState>().changeInitialPassword(_current.text, _next.text);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.read<AppState>();
    return Scaffold(
      appBar: AppBar(title: const Text('ตั้งรหัสผ่านใหม่')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Text('สวัสดี ${st.me?.displayName ?? ''}', style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 8),
            const Text('นี่คือการเข้าสู่ระบบครั้งแรกด้วยรหัสผ่านเริ่มต้น กรุณาตั้งรหัสผ่านของคุณเองก่อนใช้งาน และอย่าบอกรหัสผ่านนี้กับผู้อื่น'),
            const SizedBox(height: 20),
            TextField(
              key: const Key('current-password'),
              controller: _current,
              obscureText: true,
              decoration: const InputDecoration(labelText: 'รหัสผ่านปัจจุบัน', prefixIcon: Icon(Icons.lock_outline)),
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('new-password'),
              controller: _next,
              obscureText: true,
              decoration: const InputDecoration(labelText: 'รหัสผ่านใหม่', helperText: 'อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข', prefixIcon: Icon(Icons.password)),
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('confirm-password'),
              controller: _confirm,
              obscureText: true,
              decoration: const InputDecoration(labelText: 'ยืนยันรหัสผ่านใหม่', prefixIcon: Icon(Icons.password)),
            ),
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ],
            const SizedBox(height: 20),
            FilledButton(key: const Key('save-password'), onPressed: _busy ? null : _save, child: const Text('บันทึกรหัสผ่าน')),
            const SizedBox(height: 8),
            TextButton(onPressed: _busy ? null : st.logout, child: const Text('ออกจากระบบ')),
          ],
        ),
      ),
    );
  }
}

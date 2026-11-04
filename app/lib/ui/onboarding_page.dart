import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'theme.dart';

/// Shown after login when the user does not belong to any organization yet.
class OnboardingPage extends StatefulWidget {
  const OnboardingPage({super.key});
  @override
  State<OnboardingPage> createState() => _OnboardingPageState();
}

class _OnboardingPageState extends State<OnboardingPage> {
  final _code = TextEditingController();
  final _name = TextEditingController();
  bool _busy = false;

  Future<void> _run(Future<void> Function() fn) async {
    setState(() => _busy = true);
    try {
      await fn();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.read<AppState>();
    return Scaffold(
      appBar: AppBar(title: const Text('เริ่มต้นใช้งาน'), actions: [TextButton(onPressed: st.logout, child: const Text('ออกจากระบบ'))]),
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 460),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text('สวัสดี ${st.me?.displayName ?? ''}', style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 8),
              const Text('คุณยังไม่ได้อยู่ในองค์กรใด เข้าร่วมด้วยรหัสเชิญจากผู้ดูแล หรือสร้างองค์กรใหม่'),
              const SizedBox(height: 24),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    const Text('เข้าร่วมองค์กร', style: TextStyle(fontWeight: FontWeight.bold)),
                    const SizedBox(height: 12),
                    TextField(
                      key: const Key('join-code'),
                      controller: _code,
                      textCapitalization: TextCapitalization.characters,
                      decoration: const InputDecoration(labelText: 'รหัสเชิญ 8 หลัก', prefixIcon: Icon(Icons.vpn_key_outlined)),
                    ),
                    const SizedBox(height: 12),
                    FilledButton(onPressed: _busy ? null : () => _run(() => st.joinOrg(_code.text)), child: const Text('เข้าร่วม')),
                  ]),
                ),
              ),
              const SizedBox(height: 16),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    const Text('สร้างองค์กรใหม่', style: TextStyle(fontWeight: FontWeight.bold)),
                    const SizedBox(height: 12),
                    TextField(
                      key: const Key('org-name'),
                      controller: _name,
                      decoration: const InputDecoration(labelText: 'ชื่อองค์กร เช่น โรงพยาบาลสีชมพู', prefixIcon: Icon(Icons.apartment)),
                    ),
                    const SizedBox(height: 12),
                    OutlinedButton(
                      onPressed: _busy ? null : () => _run(() => st.createOrg(_name.text)),
                      child: const Text('สร้างองค์กร (คุณจะเป็นเจ้าของ)'),
                    ),
                  ]),
                ),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

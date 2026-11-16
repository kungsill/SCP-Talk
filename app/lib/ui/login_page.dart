import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'theme.dart';
import 'security_page.dart';

class LoginPage extends StatefulWidget {
  const LoginPage({super.key});
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _form = GlobalKey<FormState>();
  late final TextEditingController _server;
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  final _name = TextEditingController();
  final _invite = TextEditingController();
  final _mfa = TextEditingController();
  bool _register = false;
  bool _busy = false;
  bool _showPw = false;
  String? _serverStatus;

  @override
  void initState() {
    super.initState();
    final st = context.read<AppState>();
    _server = TextEditingController(text: st.serverUrl);
    final err = st.startupError;
    if (err != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) showInfo(context, err);
        st.startupError = null;
      });
    }
  }

  @override
  void dispose() {
    for (final c in [_server, _email, _password, _confirm, _name, _invite, _mfa]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _checkServer() async {
    setState(() => _serverStatus = 'กำลังตรวจสอบ...');
    try {
      final info = await context.read<AppState>().checkServer(_server.text);
      final mode = switch (info['registrationMode']) { 'invite' => 'สมัครด้วยรหัสเชิญ', 'closed' => 'ปิดรับสมัคร', _ => 'เปิดรับสมัคร' };
      setState(() => _serverStatus = '✓ ${info['name']} v${info['version']} · $mode');
    } catch (e) {
      setState(() => _serverStatus = '✗ $e');
    }
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() => _busy = true);
    final st = context.read<AppState>();
    try {
      if (_register) {
        await st.register(_server.text, email: _email.text, password: _password.text, name: _name.text, inviteCode: _invite.text);
      } else {
        await st.login(_server.text, _email.text, _password.text, code: _mfa.text.trim());
      }
    } on ApiException catch (e) {
      if (mounted) showError(context, e.message);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Form(
                key: _form,
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Image.asset('assets/logo.png', height: 120, semanticLabel: 'โรงพยาบาลสีชมพู'),
                  const SizedBox(height: 8),
                  Text('SCP Talk', textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineMedium?.copyWith(color: Brand.pink, fontWeight: FontWeight.bold)),
                  Text('ระบบสื่อสารภายในองค์กร', textAlign: TextAlign.center, style: TextStyle(color: cs.onSurfaceVariant)),
                  const SizedBox(height: 24),
                  SegmentedButton<bool>(
                    segments: const [
                      ButtonSegment(value: false, label: Text('เข้าสู่ระบบ'), icon: Icon(Icons.login)),
                      ButtonSegment(value: true, label: Text('สมัครสมาชิก', key: Key('register-tab')), icon: Icon(Icons.person_add)),
                    ],
                    selected: {_register},
                    onSelectionChanged: (v) => setState(() => _register = v.first),
                  ),
                  const SizedBox(height: 16),
                  TextFormField(
                    key: const Key('server-url'),
                    controller: _server,
                    keyboardType: TextInputType.url,
                    decoration: InputDecoration(
                      labelText: 'ที่อยู่เซิร์ฟเวอร์',
                      hintText: 'เช่น https://talk.scp-hospital.local',
                      prefixIcon: const Icon(Icons.dns_outlined),
                      suffixIcon: IconButton(tooltip: 'ทดสอบการเชื่อมต่อ', icon: const Icon(Icons.wifi_tethering), onPressed: _checkServer),
                      helperText: _serverStatus,
                      helperMaxLines: 2,
                    ),
                    validator: (v) => (v == null || v.trim().isEmpty) ? 'กรุณาระบุที่อยู่เซิร์ฟเวอร์' : null,
                  ),
                  const SizedBox(height: 12),
                  if (!_register) ...[
                    const SizedBox(height: 12),
                    TextFormField(key: const Key('login-mfa'), controller: _mfa, decoration: const InputDecoration(labelText: 'รหัส MFA / รหัสสำรอง (หากเปิดใช้)'), autocorrect: false),
                  ],
                  if (_register) ...[
                    TextFormField(
                      key: const Key('display-name'),
                      controller: _name,
                      decoration: const InputDecoration(labelText: 'ชื่อ-นามสกุล (ที่แสดง)', prefixIcon: Icon(Icons.badge_outlined)),
                      validator: (v) => (v == null || v.trim().isEmpty) ? 'กรุณาระบุชื่อ' : null,
                    ),
                    const SizedBox(height: 12),
                  ],
                  TextFormField(
                    key: const Key('email'),
                    controller: _email,
                    keyboardType: _register ? TextInputType.emailAddress : TextInputType.text,
                    autocorrect: false,
                    autofillHints: _register ? const [AutofillHints.email] : const [AutofillHints.username],
                    decoration: InputDecoration(
                      labelText: _register ? 'อีเมล' : 'เลขบัตรประชาชนหรืออีเมล',
                      prefixIcon: Icon(_register ? Icons.alternate_email : Icons.badge_outlined),
                    ),
                    validator: (v) => _register ? ((v == null || !v.contains('@')) ? 'อีเมลไม่ถูกต้อง' : null) : loginIdProblem(v ?? ''),
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    key: const Key('password'),
                    controller: _password,
                    obscureText: !_showPw,
                    decoration: InputDecoration(
                      labelText: 'รหัสผ่าน',
                      prefixIcon: const Icon(Icons.lock_outline),
                      suffixIcon: IconButton(icon: Icon(_showPw ? Icons.visibility_off : Icons.visibility), onPressed: () => setState(() => _showPw = !_showPw)),
                      helperText: _register ? 'อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข' : null,
                    ),
                    validator: (v) {
                      if (v == null || v.isEmpty) return 'กรุณาระบุรหัสผ่าน';
                      if (_register && (v.length < 8 || !v.contains(RegExp(r'[0-9]')) || !v.contains(RegExp(r'[^0-9\s]')))) {
                        return 'อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข';
                      }
                      return null;
                    },
                    onFieldSubmitted: (_) => _register ? null : _submit(),
                  ),
                  if (_register) ...[
                    const SizedBox(height: 12),
                    TextFormField(
                      key: const Key('password-confirm'),
                      controller: _confirm,
                      obscureText: !_showPw,
                      decoration: const InputDecoration(labelText: 'ยืนยันรหัสผ่าน', prefixIcon: Icon(Icons.lock_outline)),
                      validator: (v) => v != _password.text ? 'รหัสผ่านไม่ตรงกัน' : null,
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      key: const Key('invite-code'),
                      controller: _invite,
                      textCapitalization: TextCapitalization.characters,
                      decoration: const InputDecoration(labelText: 'รหัสเชิญองค์กร (ถ้ามี)', prefixIcon: Icon(Icons.vpn_key_outlined)),
                    ),
                  ],
                  const SizedBox(height: 20),
                  FilledButton.icon(
                    key: const Key('submit'),
                    onPressed: _busy ? null : _submit,
                    icon: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : Icon(_register ? Icons.person_add : Icons.login),
                    label: Padding(padding: const EdgeInsets.symmetric(vertical: 12), child: Text(_register ? 'สมัครสมาชิก' : 'เข้าสู่ระบบ')),
                  ),
                  if (!_register) Wrap(alignment: WrapAlignment.center, children: [
                    TextButton.icon(onPressed: _busy ? null : () async {
                      final st = context.read<AppState>();
                      if (_server.text.trim().isEmpty) { showError(context,'กรุณาระบุเซิร์ฟเวอร์'); return; }
                      await st.setServer(_server.text);
                      if (context.mounted) Navigator.of(context).push(MaterialPageRoute(builder: (_) => const QrLoginPage()));
                    }, icon: const Icon(Icons.qr_code), label: const Text('เข้าสู่ระบบด้วย QR')),
                    TextButton(onPressed: _busy ? null : () async {
                      final st = context.read<AppState>();
                      if (_server.text.trim().isEmpty) { showError(context,'กรุณาระบุเซิร์ฟเวอร์'); return; }
                      await st.setServer(_server.text);
                      if (context.mounted) Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SmsLoginPage()));
                    }, child: const Text('เข้าสู่ระบบด้วย SMS')),
                  ]),
                  const SizedBox(height: 16),
                  Text('ข้อมูลทั้งหมดเก็บบนเซิร์ฟเวอร์ของโรงพยาบาล', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The login field takes an email or a 13-digit national ID (spaces and
/// dashes allowed); null when it looks usable.
String? loginIdProblem(String v) {
  final t = v.trim();
  if (t.isEmpty) return 'กรุณาระบุเลขบัตรประชาชนหรืออีเมล';
  if (t.contains('@')) return null;
  return RegExp(r'^\d{13}$').hasMatch(t.replaceAll(RegExp(r'[\s-]'), '')) ? null : 'เลขบัตรประชาชนหรืออีเมลไม่ถูกต้อง';
}

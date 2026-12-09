import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import '../state/app_state.dart';
import 'theme.dart';

class SecurityPage extends StatefulWidget {
  const SecurityPage({super.key});
  @override
  State<SecurityPage> createState() => _SecurityPageState();
}

class _SecurityPageState extends State<SecurityPage> {
  Map<String, dynamic>? _state, _setup;
  final _password = TextEditingController(), _code = TextEditingController();
  bool _busy = false;
  String? _error;
  List<String>? _recovery;
  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final s = await context.read<AppState>().api.securityState();
      if (mounted) setState(() => _state = s);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _act(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
      _password.clear();
      _code.clear();
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppState>().api;
    final enabled = _state?['mfaEnabled'] == true;
    return Scaffold(
      appBar: AppBar(title: const Text('ความปลอดภัยบัญชี')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (_error != null)
            Text(_error!, style: const TextStyle(color: Colors.red)),
          if (_state == null && _error == null) const LinearProgressIndicator(),
          if (_state != null) ...[
            SwitchListTile(
              title: const Text('ปลดล็อกแอปด้วยระบบอุปกรณ์'),
              subtitle: const Text(
                'ลายนิ้วมือ ใบหน้า หรือ Windows Hello เมื่อเปิดแอปใหม่',
              ),
              value: context.watch<AppState>().deviceLockEnabled,
              onChanged: _busy
                  ? null
                  : (v) =>
                        _act(() => context.read<AppState>().setDeviceLock(v)),
            ),
            ListTile(
              leading: const Icon(Icons.verified_user),
              title: Text(enabled ? 'MFA เปิดอยู่' : 'MFA ยังไม่เปิด'),
              subtitle: const Text('ใช้แอป Authenticator และรหัสสำรอง'),
            ),
            TextField(
              key: const Key('security-password'),
              controller: _password,
              obscureText: true,
              decoration: const InputDecoration(labelText: 'รหัสผ่านปัจจุบัน'),
            ),
            const SizedBox(height: 12),
            if (_setup != null) ...[
              const Text('สแกนด้วยแอป Authenticator แล้วกรอกรหัส 6 หลัก'),
              Center(
                child: QrImageView(
                  data: _setup!['uri'] as String,
                  size: 220,
                  backgroundColor: Colors.white,
                ),
              ),
              SelectableText(_setup!['secret'] as String),
            ],
            if (enabled || _setup != null)
              TextField(
                key: const Key('security-code'),
                controller: _code,
                decoration: const InputDecoration(
                  labelText: 'รหัส Authenticator หรือรหัสสำรอง',
                ),
                autocorrect: false,
              ),
            const SizedBox(height: 12),
            if (!enabled && _setup == null)
              FilledButton(
                onPressed: _busy
                    ? null
                    : () => _act(() async {
                        final setup = await api.setupMfa(_password.text);
                        if (mounted) setState(() => _setup = setup);
                      }),
                child: const Text('เริ่มเปิด MFA'),
              ),
            if (!enabled && _setup != null)
              FilledButton(
                onPressed: _busy
                    ? null
                    : () => _act(() async {
                        final codes = await api.enableMfa(_code.text.trim());
                        if (mounted) {
                          setState(() {
                            _recovery = codes;
                            _setup = null;
                          });
                        }
                      }),
                child: const Text('ยืนยันเปิด MFA'),
              ),
            if (enabled)
              OutlinedButton(
                onPressed: _busy
                    ? null
                    : () => _act(() async {
                        await api.disableMfa(_password.text, _code.text.trim());
                        if (mounted) setState(() => _recovery = null);
                      }),
                child: const Text('ปิด MFA'),
              ),
            if (_recovery != null)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'บันทึกรหัสสำรองไว้ในที่ปลอดภัย แสดงครั้งเดียว แต่ละรหัสใช้ได้ครั้งเดียว',
                      ),
                      SelectableText(_recovery!.join('\n')),
                      TextButton(
                        onPressed: () => Clipboard.setData(
                          ClipboardData(text: _recovery!.join('\n')),
                        ),
                        child: const Text('คัดลอกรหัสสำรอง'),
                      ),
                    ],
                  ),
                ),
              ),
            const Divider(height: 32),
            ListTile(
              leading: const Icon(Icons.phone_android),
              title: const Text('เบอร์โทรที่ยืนยันแล้ว'),
              subtitle: Text('${_state!['verifiedPhone'] ?? ''}'),
              trailing: TextButton(
                onPressed: _state!['smsConfigured'] == true
                    ? () async {
                        await Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => const SmsLoginPage(enroll: true),
                          ),
                        );
                        _load();
                      }
                    : null,
                child: const Text('ยืนยันเบอร์'),
              ),
            ),
            if (_state!['smsConfigured'] != true)
              const Text('ยังไม่ได้ตั้งค่าบริการ SMS บนเซิร์ฟเวอร์'),
            ListTile(
              leading: const Icon(Icons.qr_code_scanner),
              title: const Text('อนุมัติเข้าสู่ระบบด้วย QR'),
              subtitle: const Text(
                'สแกนจากอุปกรณ์ที่คุณกำลังเข้าสู่ระบบเท่านั้น',
              ),
              onTap: () => Navigator.of(
                context,
              ).push(MaterialPageRoute(builder: (_) => const ApproveQrPage())),
            ),
          ],
          if (_busy) const LinearProgressIndicator(),
        ],
      ),
    );
  }
}

class QrLoginPage extends StatefulWidget {
  const QrLoginPage({super.key});
  @override
  State<QrLoginPage> createState() => _QrLoginPageState();
}

class _QrLoginPageState extends State<QrLoginPage> {
  Map<String, dynamic>? _challenge;
  String? _error;
  Timer? _timer;
  bool _polling = false;
  @override
  void initState() {
    super.initState();
    _create();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _create() async {
    _timer?.cancel();
    setState(() {
      _challenge = null;
      _error = null;
    });
    try {
      final c = await context.read<AppState>().api.createQrLogin();
      if (!mounted) return;
      setState(() => _challenge = c);
      _timer = Timer.periodic(const Duration(seconds: 2), (_) => _poll());
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _poll() async {
    if (_polling || _challenge == null) return;
    _polling = true;
    final st = context.read<AppState>();
    try {
      final done = await st.api.pollQrLogin(
        _challenge!['id'] as String,
        _challenge!['pollSecret'] as String,
      );
      if (done) {
        _timer?.cancel();
        if (mounted) {
          await st.finishAlternativeLogin();
          if (mounted) Navigator.pop(context);
        }
      }
    } catch (e) {
      _timer?.cancel();
      if (mounted) setState(() => _error = 'QR หมดอายุหรือใช้งานไม่ได้: $e');
    } finally {
      _polling = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = _challenge;
    final uri = c == null
        ? ''
        : Uri(
            scheme: 'scptalk',
            host: 'login',
            queryParameters: {
              'server': context.read<AppState>().api.baseUrl,
              'id': c['id'] as String,
              'secret': c['approvalSecret'] as String,
            },
          ).toString();
    return Scaffold(
      appBar: AppBar(title: const Text('เข้าสู่ระบบด้วย QR')),
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(
            children: [
              const Text(
                'เปิด “ฉัน → ความปลอดภัยบัญชี → อนุมัติเข้าสู่ระบบด้วย QR” บนอุปกรณ์ที่เข้าสู่ระบบแล้ว',
              ),
              if (c != null && _error == null) ...[
                QrImageView(
                  data: uri,
                  size: 260,
                  backgroundColor: Colors.white,
                ),
                const Text('ใช้ได้ 2 นาที ห้ามส่ง QR ให้ผู้อื่น'),
                TextButton(
                  onPressed: () => Clipboard.setData(ClipboardData(text: uri)),
                  child: const Text('คัดลอกข้อมูล QR'),
                ),
              ],
              if (_error != null) Text(_error!),
              if (c == null && _error == null)
                const CircularProgressIndicator(),
              if (_error != null)
                FilledButton(
                  onPressed: _create,
                  child: const Text('สร้าง QR ใหม่'),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class ApproveQrPage extends StatefulWidget {
  const ApproveQrPage({super.key});
  @override
  State<ApproveQrPage> createState() => _ApproveQrPageState();
}

class _ApproveQrPageState extends State<ApproveQrPage> {
  final _uri = TextEditingController(),
      _password = TextEditingController(),
      _code = TextEditingController();
  Uri? _parsed;
  Map<String, dynamic>? _device;
  bool _busy = false;
  String? _error;
  @override
  void dispose() {
    _uri.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _inspect() async {
    setState(() {
      _busy = true;
      _error = null;
      _device = null;
    });
    try {
      final u = Uri.parse(_uri.text.trim());
      final api = context.read<AppState>().api;
      if (u.scheme != 'scptalk' ||
          u.host != 'login' ||
          u.queryParameters['server'] != api.baseUrl ||
          u.queryParameters['id'] == null ||
          u.queryParameters['secret'] == null) {
        throw const FormatException('QR ไม่ถูกต้องหรือเป็นคนละเซิร์ฟเวอร์');
      }
      final d = await api.inspectQrLogin(
        u.queryParameters['id']!,
        u.queryParameters['secret']!,
      );
      if (mounted) {
        setState(() {
          _device = d;
          _parsed = u;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _scan() async {
    final value = await Navigator.of(
      context,
    ).push<String>(MaterialPageRoute(builder: (_) => const _ScannerPage()));
    if (value != null && mounted) {
      _uri.text = value;
      await _inspect();
    }
  }

  Future<void> _approve() async {
    setState(() => _busy = true);
    try {
      await context.read<AppState>().api.approveQrLogin(
        _parsed!.queryParameters['id']!,
        _parsed!.queryParameters['secret']!,
        _password.text,
        _code.text.trim(),
      );
      if (mounted) {
        showInfo(context, 'อนุมัติอุปกรณ์แล้ว');
        Navigator.pop(context);
      }
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('อนุมัติอุปกรณ์')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const Text(
          'อนุมัติเฉพาะ QR จากอุปกรณ์ที่คุณเป็นผู้เริ่มเข้าสู่ระบบเอง',
        ),
        if (Platform.isAndroid || Platform.isIOS)
          OutlinedButton.icon(
            onPressed: _busy ? null : _scan,
            icon: const Icon(Icons.qr_code_scanner),
            label: const Text('สแกน QR'),
          ),
        TextField(
          controller: _uri,
          decoration: const InputDecoration(labelText: 'หรือวางข้อมูล QR'),
          onChanged: (_) => setState(() {
            _device = null;
            _parsed = null;
          }),
        ),
        TextButton(
          onPressed: _busy ? null : _inspect,
          child: const Text('ตรวจสอบอุปกรณ์'),
        ),
        if (_device != null) ...[
          Text(
            'อุปกรณ์: ${_device!['deviceName']}\nแพลตฟอร์ม: ${_device!['platform']}',
            style: Theme.of(context).textTheme.titleMedium,
          ),
          TextField(
            controller: _password,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'รหัสผ่านของคุณ'),
          ),
          TextField(
            controller: _code,
            decoration: const InputDecoration(
              labelText: 'รหัส MFA (หากเปิดใช้)',
            ),
          ),
          FilledButton(
            onPressed: _busy ? null : _approve,
            child: const Text('อนุมัติให้อุปกรณ์นี้เข้าสู่ระบบ'),
          ),
        ],
        if (_error != null)
          Text(_error!, style: const TextStyle(color: Colors.red)),
        if (_busy) const LinearProgressIndicator(),
      ],
    ),
  );
}

class _ScannerPage extends StatefulWidget {
  const _ScannerPage();
  @override
  State<_ScannerPage> createState() => _ScannerPageState();
}

class _ScannerPageState extends State<_ScannerPage> {
  final _controller = MobileScannerController();
  bool _done = false;
  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('สแกน QR')),
    body: MobileScanner(
      controller: _controller,
      onDetect: (capture) {
        final raw = capture.barcodes.firstOrNull?.rawValue;
        if (!_done && raw != null && raw.startsWith('scptalk://login')) {
          _done = true;
          Navigator.pop(context, raw);
        }
      },
    ),
  );
}

class DeviceUnlockPage extends StatefulWidget {
  const DeviceUnlockPage({super.key});
  @override
  State<DeviceUnlockPage> createState() => _DeviceUnlockPageState();
}

class _DeviceUnlockPageState extends State<DeviceUnlockPage> {
  bool _busy = false;
  String? _error;
  Future<void> _unlock() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await context.read<AppState>().unlock();
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.lock, size: 64),
            const SizedBox(height: 16),
            const Text('SCP Talk ล็อกอยู่'),
            FilledButton(
              onPressed: _busy ? null : _unlock,
              child: const Text('ปลดล็อกด้วยระบบอุปกรณ์'),
            ),
            TextButton(
              onPressed: _busy ? null : () => context.read<AppState>().logout(),
              child: const Text('ออกจากระบบและใช้รหัสผ่าน'),
            ),
            if (_error != null) Text(_error!),
          ],
        ),
      ),
    ),
  );
}

class SmsLoginPage extends StatefulWidget {
  final bool enroll;
  const SmsLoginPage({super.key, this.enroll = false});
  @override
  State<SmsLoginPage> createState() => _SmsLoginPageState();
}

class _SmsLoginPageState extends State<SmsLoginPage> {
  final _phone = TextEditingController(),
      _code = TextEditingController(),
      _password = TextEditingController(),
      _mfa = TextEditingController();
  String? _challenge, _error;
  bool _busy = false;
  @override
  void dispose() {
    for (final c in [_phone, _code, _password, _mfa]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _run(bool verify) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final st = context.read<AppState>();
    try {
      if (!verify) {
        final id = await st.api.requestSms(
          _phone.text.trim(),
          password: widget.enroll ? _password.text : null,
        );
        if (mounted) setState(() => _challenge = id);
      } else {
        await st.api.verifySms(
          _challenge!,
          _code.text.trim(),
          enroll: widget.enroll,
          mfaCode: _mfa.text.trim(),
        );
        if (!widget.enroll) await st.finishAlternativeLogin();
        if (mounted) Navigator.pop(context);
      }
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.enroll ? 'ยืนยันเบอร์โทร' : 'เข้าสู่ระบบด้วย SMS'),
    ),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(
          widget.enroll
              ? 'ยืนยันเบอร์ที่จะใช้เข้าสู่ระบบ'
              : 'ใช้เบอร์ที่ยืนยันไว้ในบัญชีแล้วเท่านั้น',
        ),
        TextField(
          controller: _phone,
          keyboardType: TextInputType.phone,
          decoration: const InputDecoration(
            labelText: 'เบอร์รูปแบบ +66812345678',
          ),
          onChanged: (_) => setState(() => _challenge = null),
        ),
        if (widget.enroll)
          TextField(
            controller: _password,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'รหัสผ่านปัจจุบัน'),
          ),
        OutlinedButton(
          onPressed: _busy ? null : () => _run(false),
          child: const Text('ส่งรหัส SMS'),
        ),
        if (_challenge != null) ...[
          const Text(
            'หากเบอร์นี้ลงทะเบียนแล้ว ระบบจะส่งรหัสให้ รหัสใช้ได้ 5 นาที',
          ),
          TextField(
            controller: _code,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(labelText: 'รหัสจาก SMS'),
          ),
          if (!widget.enroll)
            TextField(
              controller: _mfa,
              decoration: const InputDecoration(
                labelText: 'รหัส MFA (หากเปิดใช้)',
              ),
            ),
          FilledButton(
            onPressed: _busy ? null : () => _run(true),
            child: const Text('ยืนยัน'),
          ),
        ],
        if (_error != null)
          Text(_error!, style: const TextStyle(color: Colors.red)),
        if (_busy) const LinearProgressIndicator(),
      ],
    ),
  );
}

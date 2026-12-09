import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import '../state/app_state.dart';
import 'theme.dart';

class SecretKeysPage extends StatefulWidget {
  final String conversationId;
  const SecretKeysPage({super.key, required this.conversationId});
  @override
  State<SecretKeysPage> createState() => _SecretKeysPageState();
}

class _SecretKeysPageState extends State<SecretKeysPage> {
  final _input = TextEditingController();
  String? _key;
  bool _show = false, _busy = false;
  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final key = await context.read<AppState>().secrets?.exportKey(
      widget.conversationId,
    );
    if (mounted) setState(() => _key = key);
  }

  Future<void> _save(bool create) async {
    setState(() => _busy = true);
    try {
      final st = context.read<AppState>();
      final secrets = st.secrets;
      if (secrets == null) throw StateError('ยังไม่ได้เข้าสู่ระบบ');
      if (create) {
        await secrets.createKey(widget.conversationId);
      } else {
        var key = _input.text.trim();
        if (key.startsWith('scptalk://')) {
          final u = Uri.parse(key);
          if (u.host != 'secret' ||
              u.queryParameters['server'] != st.api.baseUrl ||
              u.queryParameters['conv'] != widget.conversationId) {
            throw const FormatException('กุญแจเป็นของคนละห้องหรือเซิร์ฟเวอร์');
          }
          key = u.queryParameters['key'] ?? '';
        }
        if (_key != null) {
          final ok = await showDialog<bool>(
            context: context,
            builder: (ctx) => AlertDialog(
              content: const Text(
                'แทนที่กุญแจปัจจุบัน? ข้อความเก่าที่ใช้กุญแจเดิมจะอ่านไม่ได้',
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(ctx, false),
                  child: const Text('ยกเลิก'),
                ),
                FilledButton(
                  onPressed: () => Navigator.pop(ctx, true),
                  child: const Text('แทนที่'),
                ),
              ],
            ),
          );
          if (ok != true) return;
        }
        await secrets.importKey(widget.conversationId, key);
      }
      _input.clear();
      await _load();
      final c = st.engine?.conversations[widget.conversationId];
      if (c != null) st.engine!.adopt(c);
      if (mounted) showInfo(context, 'เก็บกุญแจในอุปกรณ์แล้ว');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.read<AppState>();
    final bundle = _key == null
        ? ''
        : Uri(
            scheme: 'scptalk',
            host: 'secret',
            queryParameters: {
              'server': st.api.baseUrl,
              'conv': widget.conversationId,
              'key': _key!,
            },
          ).toString();
    return Scaffold(
      appBar: AppBar(title: const Text('กุญแจแชตเข้ารหัส')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          const Text(
            'เนื้อหาข้อความใช้ AES-256-GCM เซิร์ฟเวอร์ไม่เก็บกุญแจ ส่งกุญแจถึงผู้ร่วมสนทนาผ่านช่องทางอื่นและยืนยันตัวตนกันก่อน',
          ),
          const SizedBox(height: 12),
          Text(
            _key == null ? 'อุปกรณ์นี้ยังไม่มีกุญแจ' : 'อุปกรณ์นี้มีกุญแจแล้ว',
          ),
          if (_key == null)
            OutlinedButton(
              onPressed: _busy ? null : () => _save(true),
              child: const Text('สร้างกุญแจใหม่สำหรับห้องนี้'),
            ),
          if (_key != null) ...[
            SwitchListTile(
              title: const Text('แสดงกุญแจเพื่อส่งให้ผู้ร่วมสนทนา'),
              value: _show,
              onChanged: (v) => setState(() => _show = v),
            ),
            if (_show) ...[
              Center(
                child: QrImageView(
                  data: bundle,
                  size: 240,
                  backgroundColor: Colors.white,
                ),
              ),
              SelectableText(_key!),
              TextButton(
                onPressed: () => Clipboard.setData(ClipboardData(text: bundle)),
                child: const Text('คัดลอกกุญแจและข้อมูลห้อง'),
              ),
              const Text(
                'ผู้ที่มีกุญแจและสำเนาข้อความสามารถอ่านข้อความได้ ห้ามส่งกุญแจในห้องแชตนี้',
              ),
            ],
          ],
          const Divider(height: 32),
          TextField(
            key: const Key('secret-key-input'),
            controller: _input,
            autocorrect: false,
            enableSuggestions: false,
            decoration: const InputDecoration(
              labelText: 'วางกุญแจที่ได้รับจากผู้ร่วมสนทนา',
            ),
          ),
          FilledButton(
            onPressed: _busy ? null : () => _save(false),
            child: const Text('นำเข้ากุญแจ'),
          ),
          const SizedBox(height: 20),
          const Text(
            'รองรับข้อความเท่านั้น ไม่รองรับไฟล์/ข้อความด่วน/ส่งต่อในห้องเข้ารหัส ข้อมูลสมาชิกและเวลาส่งยังปรากฏบนเซิร์ฟเวอร์ ไม่มีการกู้คืนกุญแจที่สูญหาย และไม่ได้ป้องกันการจับภาพหน้าจอ',
          ),
        ],
      ),
    );
  }
}

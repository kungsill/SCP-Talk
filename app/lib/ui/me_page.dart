import 'dart:convert';
import 'dart:io';

import 'package:client_core/client_core.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'member_picker.dart';
import 'theme.dart';
import 'avatar_photos.dart';
import 'security_page.dart';
import 'update_prompt.dart';
import 'org_files_page.dart';
import 'status_sheet.dart';

/// Set by tools/publish-android.ps1; also proves the APK carries fresh Dart code.
const _buildRev = String.fromEnvironment('SCP_BUILD_REV');

class MePage extends StatelessWidget {
  const MePage({super.key});

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final org = st.org;
    return Scaffold(
      appBar: AppBar(title: const Text('ฉัน')),
      body: ListView(children: [
        const _ProfileHeader(),
        const MyStatusTile(),
        const Divider(),
        if (org != null)
          ListTile(
            leading: const Icon(Icons.apartment),
            title: Text(org.name),
            subtitle: Text('${org.memberCount} สมาชิก · บทบาท: ${roleLabel(org.myRole)}'),
            trailing: st.orgs.length > 1 ? const Icon(Icons.swap_horiz) : null,
            onTap: st.orgs.length > 1
                ? () => showModalBottomSheet(
                      context: context,
                      builder: (ctx) => SafeArea(
                        child: Column(mainAxisSize: MainAxisSize.min, children: [
                          for (final o in st.orgs)
                            ListTile(
                              title: Text(o.name),
                              trailing: o.id == org.id ? const Icon(Icons.check) : null,
                              onTap: () {
                                st.selectOrg(o);
                                Navigator.pop(ctx);
                              },
                            ),
                        ]),
                      ),
                    )
                : null,
          ),
        if (org != null && org.isAdmin)
          ListTile(
            leading: const Icon(Icons.admin_panel_settings_outlined),
            title: const Text('จัดการองค์กร'),
            subtitle: const Text('รหัสเชิญ สมาชิก แผนก บันทึกการใช้งาน'),
            onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const OrgAdminPage())),
          ),
        ListTile(
          leading: const Icon(Icons.group_add_outlined),
          title: const Text('เข้าร่วม/สร้างองค์กรอื่น'),
          onTap: () => _joinOrCreate(context),
        ),
        const Divider(),
        ListTile(leading: const Icon(Icons.password), title: const Text('เปลี่ยนรหัสผ่าน'), onTap: () => _changePassword(context)),
        ListTile(leading: const Icon(Icons.security), title: const Text('ความปลอดภัยบัญชี'), subtitle: const Text('MFA, QR login และเบอร์โทร'), onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SecurityPage()))),
        if (org != null) ListTile(leading: const Icon(Icons.folder_shared_outlined), title: const Text('ไฟล์องค์กร'), onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => OrgFilesPage(orgId: org.id, orgName: org.name)))),
        ListTile(
          leading: const Icon(Icons.devices),
          title: const Text('อุปกรณ์ที่เข้าสู่ระบบ'),
          subtitle: const Text('ดูและยกเลิกการเข้าสู่ระบบบนอุปกรณ์อื่น'),
          onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SessionsPage())),
        ),
        const Divider(),
        ListTile(leading: const Icon(Icons.dns_outlined), title: const Text('เซิร์ฟเวอร์'), subtitle: Text(st.api.baseUrl)),
        FutureBuilder(
          future: PackageInfo.fromPlatform(),
          builder: (_, snap) => ListTile(leading: const Icon(Icons.info_outline), title: const Text('เวอร์ชัน'), subtitle: Text(snap.hasData ? '${snap.data!.version}+${snap.data!.buildNumber} · ${st.platformName}${_buildRev.isEmpty ? '' : ' · $_buildRev'}' : '')),
        ),
        if (Platform.isAndroid)
          ListTile(
            leading: const Icon(Icons.system_update_outlined),
            title: const Text('ตรวจสอบอัปเดต'),
            onTap: () => checkForUpdate(context, Updater.forApi(st.api), manual: true),
          ),
        ListTile(
          key: const Key('logout'),
          leading: const Icon(Icons.logout, color: Colors.red),
          title: const Text('ออกจากระบบ', style: TextStyle(color: Colors.red)),
          onTap: () async {
            final ok = await showDialog<bool>(
              context: context,
              builder: (ctx) => AlertDialog(
                content: const Text('ออกจากระบบบนอุปกรณ์นี้?'),
                actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('ยกเลิก')), FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('ออกจากระบบ'))],
              ),
            );
            if (ok == true) await st.logout();
          },
        ),
      ]),
    );
  }

  Future<void> _joinOrCreate(BuildContext context) async {
    final st = context.read<AppState>();
    final code = TextEditingController();
    final name = TextEditingController();
    await showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('องค์กร'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          TextField(controller: code, decoration: const InputDecoration(labelText: 'รหัสเชิญ')),
          const SizedBox(height: 8),
          const Text('หรือ'),
          const SizedBox(height: 8),
          TextField(controller: name, decoration: const InputDecoration(labelText: 'ชื่อองค์กรใหม่')),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('ยกเลิก')),
          FilledButton(
            onPressed: () async {
              try {
                if (code.text.trim().isNotEmpty) {
                  await st.joinOrg(code.text);
                } else if (name.text.trim().isNotEmpty) {
                  await st.createOrg(name.text);
                }
                if (ctx.mounted) Navigator.pop(ctx);
              } catch (e) {
                if (ctx.mounted) showError(ctx, e);
              }
            },
            child: const Text('ตกลง'),
          ),
        ],
      ),
    );
  }

  Future<void> _changePassword(BuildContext context) async {
    final st = context.read<AppState>();
    final cur = TextEditingController();
    final next = TextEditingController();
    await showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('เปลี่ยนรหัสผ่าน'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          TextField(controller: cur, obscureText: true, decoration: const InputDecoration(labelText: 'รหัสผ่านปัจจุบัน')),
          const SizedBox(height: 8),
          TextField(controller: next, obscureText: true, decoration: const InputDecoration(labelText: 'รหัสผ่านใหม่')),
          const SizedBox(height: 8),
          PasswordRules(controller: next),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('ยกเลิก')),
          FilledButton(
            onPressed: () async {
              try {
                await st.api.changePassword(cur.text, next.text);
                if (ctx.mounted) {
                  Navigator.pop(ctx);
                  showInfo(context, 'เปลี่ยนรหัสผ่านแล้ว อุปกรณ์อื่นถูกออกจากระบบ');
                }
              } catch (e) {
                if (ctx.mounted) showError(ctx, e);
              }
            },
            child: const Text('บันทึก'),
          ),
        ],
      ),
    );
  }
}

class ProfileEditPage extends StatefulWidget {
  const ProfileEditPage({super.key});
  @override
  State<ProfileEditPage> createState() => _ProfileEditPageState();
}

class _ProfileEditPageState extends State<ProfileEditPage> {
  late final AppState st = context.read<AppState>();
  late final _name = TextEditingController(text: st.me?.displayName);
  late final _title = TextEditingController(text: st.me?.title);
  late final _phone = TextEditingController(text: st.me?.phone);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('แก้ไขโปรไฟล์'), actions: [
        TextButton(
          onPressed: () async {
            try {
              await st.api.updateMe(displayName: _name.text, title: _title.text, phone: _phone.text);
              await st.refreshMembers();
              if (context.mounted) Navigator.pop(context);
            } catch (e) {
              if (context.mounted) showError(context, e);
            }
          },
          child: const Text('บันทึก'),
        ),
      ]),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        TextField(controller: _name, decoration: const InputDecoration(labelText: 'ชื่อที่แสดง')),
        const SizedBox(height: 12),
        TextField(controller: _title, decoration: const InputDecoration(labelText: 'ตำแหน่ง')),
        const SizedBox(height: 12),
        TextField(controller: _phone, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'เบอร์โทรภายใน/มือถือ')),
      ]),
    );
  }
}

class SessionsPage extends StatefulWidget {
  const SessionsPage({super.key});
  @override
  State<SessionsPage> createState() => _SessionsPageState();
}

class _SessionsPageState extends State<SessionsPage> {
  List<DeviceSession>? _items;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final items = await context.read<AppState>().api.sessions();
      if (mounted) setState(() => _items = items);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = _items;
    final fmt = DateFormat('d MMM y HH:mm', 'th');
    return Scaffold(
      appBar: AppBar(title: const Text('อุปกรณ์ที่เข้าสู่ระบบ')),
      body: items == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(children: [
              for (final s in items)
                ListTile(
                  leading: Icon(s.platform == 'android' ? Icons.phone_android : Icons.desktop_windows),
                  title: Text('${s.deviceName.isEmpty ? s.platform : s.deviceName}${s.current ? ' (อุปกรณ์นี้)' : ''}'),
                  subtitle: Text('ใช้งานล่าสุด ${fmt.format(s.lastUsedAt)} · IP ${s.ip}'),
                  trailing: s.current
                      ? null
                      : TextButton(
                          onPressed: () async {
                            try {
                              await context.read<AppState>().api.revokeSession(s.id);
                              _load();
                            } catch (e) {
                              if (context.mounted) showError(context, e);
                            }
                          },
                          child: const Text('ออกจากระบบ', style: TextStyle(color: Colors.red)),
                        ),
                ),
            ]),
    );
  }
}

/// Organization administration for owners and admins.
class OrgAdminPage extends StatefulWidget {
  const OrgAdminPage({super.key});
  @override
  State<OrgAdminPage> createState() => _OrgAdminPageState();
}

class _OrgAdminPageState extends State<OrgAdminPage> {
  late final AppState st = context.read<AppState>();
  List<Department> _deps = [];
  List<AuditEntry>? _audit;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final org = st.org!;
    try {
      final deps = await st.api.departments(org.id);
      final audit = await st.api.audit(org.id);
      await st.refreshMembers();
      if (mounted) setState(() => (_deps = deps, _audit = audit));
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _try(Future<void> Function() fn) async {
    try {
      await fn();
      await _load();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  void _editMember(Member m) {
    final org = st.org!;
    showModalBottomSheet(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(title: Text(m.displayName), subtitle: Text('${m.email} · ${roleLabel(m.role)}')),
          if (org.myRole == 'owner' && m.role == 'member')
            ListTile(leading: const Icon(Icons.shield_outlined), title: const Text('ตั้งเป็นผู้ดูแล'), onTap: () {
              Navigator.pop(ctx);
              _try(() => st.api.updateMember(org.id, m.userId, role: 'admin'));
            }),
          if (org.myRole == 'owner' && m.role == 'admin')
            ListTile(leading: const Icon(Icons.remove_moderator_outlined), title: const Text('ยกเลิกผู้ดูแล'), onTap: () {
              Navigator.pop(ctx);
              _try(() => st.api.updateMember(org.id, m.userId, role: 'member'));
            }),
          if (org.myRole == 'owner' && m.role != 'owner')
            ListTile(leading: const Icon(Icons.key), title: const Text('โอนความเป็นเจ้าของ'), onTap: () {
              Navigator.pop(ctx);
              _try(() => st.api.updateMember(org.id, m.userId, role: 'owner'));
            }),
          if (_deps.isNotEmpty)
            ListTile(
              leading: const Icon(Icons.account_tree_outlined),
              title: Text('แผนก: ${m.departmentName ?? '-'}'),
              onTap: () async {
                Navigator.pop(ctx);
                final d = await showDialog<String>(
                  context: context,
                  builder: (c2) => SimpleDialog(title: const Text('เลือกแผนก'), children: [
                    SimpleDialogOption(onPressed: () => Navigator.pop(c2, ''), child: const Text('— ไม่ระบุ —')),
                    for (final dep in _deps) SimpleDialogOption(onPressed: () => Navigator.pop(c2, dep.id), child: Text(dep.name)),
                  ]),
                );
                if (d != null) await _try(() => st.api.updateMember(org.id, m.userId, departmentId: d));
              },
            ),
          if (roleRank(org.myRole) > roleRank(m.role))
            ListTile(
              leading: const Icon(Icons.person_remove_outlined, color: Colors.red),
              title: const Text('นำออกจากองค์กร', style: TextStyle(color: Colors.red)),
              onTap: () {
                Navigator.pop(ctx);
                _try(() => st.api.removeMember(org.id, m.userId));
              },
            ),
        ]),
      ),
    );
  }

  static int roleRank(String r) => switch (r) { 'owner' => 3, 'admin' => 2, _ => 1 };

  @override
  Widget build(BuildContext context) {
    final s = context.watch<AppState>();
    final org = s.org!;
    final me = s.me!.id;
    return DefaultTabController(
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: Text('จัดการ ${org.name}'),
          bottom: const TabBar(tabs: [Tab(text: 'สมาชิก'), Tab(text: 'แผนก'), Tab(text: 'บันทึกการใช้งาน')]),
        ),
        body: TabBarView(children: [
          ListView(children: [
            Card(
              margin: const EdgeInsets.all(12),
              child: ListTile(
                leading: const Icon(Icons.vpn_key),
                title: SelectableText(org.inviteCode ?? '-', style: const TextStyle(fontSize: 22, letterSpacing: 4, fontWeight: FontWeight.bold)),
                subtitle: const Text('รหัสเชิญสำหรับให้บุคลากรเข้าร่วม'),
                trailing: Wrap(children: [
                  IconButton(tooltip: 'คัดลอก', icon: const Icon(Icons.copy), onPressed: () => Clipboard.setData(ClipboardData(text: org.inviteCode ?? ''))),
                  IconButton(
                    tooltip: 'สร้างรหัสใหม่ (รหัสเดิมใช้ไม่ได้)',
                    icon: const Icon(Icons.refresh),
                    onPressed: () => _try(() async {
                      await st.api.rotateInvite(org.id);
                      await st.reloadOrgs();
                    }),
                  ),
                ]),
              ),
            ),
            for (final m in s.members)
              ListTile(
                leading: Avatar(name: m.displayName, seed: m.userId, online: s.isOnline(m.userId), photo: m.avatarFileId),
                title: Text(m.displayName),
                subtitle: memberSubtitle(m),
                trailing: Text(roleLabel(m.role)),
                onTap: m.userId == me ? null : () => _editMember(m),
              ),
          ]),
          ListView(children: [
            ListTile(
              leading: const Icon(Icons.add),
              title: const Text('เพิ่มแผนก'),
              onTap: () async {
                final ctl = TextEditingController();
                final name = await showDialog<String>(
                  context: context,
                  builder: (ctx) => AlertDialog(
                    title: const Text('ชื่อแผนก'),
                    content: TextField(controller: ctl, autofocus: true),
                    actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('ยกเลิก')), FilledButton(onPressed: () => Navigator.pop(ctx, ctl.text), child: const Text('เพิ่ม'))],
                  ),
                );
                if (name != null && name.trim().isNotEmpty) await _try(() => st.api.createDepartment(org.id, name.trim()));
              },
            ),
            for (final d in _deps)
              ListTile(
                leading: const Icon(Icons.account_tree_outlined),
                title: Text(d.name),
                subtitle: Text('${d.memberCount} คน'),
                trailing: IconButton(icon: const Icon(Icons.delete_outline), onPressed: () => _try(() => st.api.deleteDepartment(org.id, d.id))),
              ),
          ]),
          _audit == null
              ? const Center(child: CircularProgressIndicator())
              : ListView(children: [
                  for (final a in _audit!)
                    ListTile(
                      dense: true,
                      title: Text('${a.action}  ${a.detail}'),
                      subtitle: Text('${DateFormat('d/M/y HH:mm:ss').format(a.createdAt)} · ${a.actorName} · ${a.ip}'),
                    ),
                ]),
        ]),
      ),
    );
  }
}

/// My picture with a camera button, name and job title, and the profile editor.
class _ProfileHeader extends StatefulWidget {
  const _ProfileHeader();
  @override
  State<_ProfileHeader> createState() => _ProfileHeaderState();
}

class _ProfileHeaderState extends State<_ProfileHeader> {
  bool _busy = false;

  Future<void> _run(Future<void> Function() job, String done) async {
    setState(() => _busy = true);
    try {
      await job();
      if (mounted) showInfo(context, done);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _pick() async {
    final st = context.read<AppState>();
    final res = await FilePicker.platform.pickFiles(type: FileType.image, withData: true);
    final bytes = res?.files.single.bytes;
    if (bytes == null) return;
    await _run(() async {
      final Uint8List square;
      try {
        square = await squarePhoto(bytes);
      } catch (_) {
        throw 'เปิดรูปนี้ไม่ได้ ลองรูป JPG หรือ PNG';
      }
      await st.setAvatar(square);
    }, 'เปลี่ยนรูปโปรไฟล์แล้ว');
  }

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final me = st.me;
    final cs = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 8, 4),
      child: Row(children: [
        Stack(clipBehavior: Clip.none, children: [
          Avatar(name: me?.displayName ?? '', seed: me?.id ?? '', size: 72, photo: me?.avatarFileId),
          Positioned(
            right: -6,
            bottom: -6,
            child: Material(
              color: cs.primary,
              shape: CircleBorder(side: BorderSide(color: cs.surface, width: 3)),
              child: IconButton(
                tooltip: 'เปลี่ยนรูปโปรไฟล์',
                visualDensity: VisualDensity.compact,
                constraints: const BoxConstraints(minWidth: 34, minHeight: 34),
                padding: EdgeInsets.zero,
                icon: _busy ? SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: cs.onPrimary)) : Icon(Icons.photo_camera, size: 17, color: cs.onPrimary),
                onPressed: _busy ? null : _pick,
              ),
            ),
          ),
        ]),
        const SizedBox(width: 18),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(me?.displayName ?? '', style: Theme.of(context).textTheme.titleLarge),
            if ((me?.title ?? '').isNotEmpty) Text(me!.title),
            Text(me?.email ?? '', style: TextStyle(color: cs.onSurfaceVariant, fontSize: 13)),
            if (me?.avatarFileId != null)
              TextButton.icon(
                style: TextButton.styleFrom(foregroundColor: cs.error, padding: EdgeInsets.zero, visualDensity: VisualDensity.compact),
                onPressed: _busy ? null : () => _run(st.removeAvatar, 'ลบรูปโปรไฟล์แล้ว'),
                icon: const Icon(Icons.delete_outline, size: 16),
                label: const Text('ลบรูป'),
              ),
          ]),
        ),
        IconButton(
          tooltip: 'แก้ไขโปรไฟล์',
          icon: const Icon(Icons.edit_outlined),
          onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ProfileEditPage())),
        ),
      ]),
    );
  }
}

/// The server's password rules: 8+ characters (at most 72 bytes), a digit, and another visible character.
({bool length, bool letter, bool digit}) passwordChecks(String pw) {
  final runes = pw.runes.toList();
  return (
    length: runes.length >= 8 && utf8.encode(pw).length <= 72,
    letter: runes.any((r) => r > 0x20 && (r < 0x30 || r > 0x39)),
    digit: runes.any((r) => r >= 0x30 && r <= 0x39),
  );
}

/// Rules that tick as the new password is typed.
class PasswordRules extends StatelessWidget {
  final TextEditingController controller;
  const PasswordRules({super.key, required this.controller});
  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: controller,
        builder: (context, _) {
          final c = passwordChecks(controller.text);
          final ok = Theme.of(context).brightness == Brightness.dark ? const Color(0xFF4CC283) : const Color(0xFF1D8A4E);
          Widget rule(String key, bool met, String text) => Padding(
                key: Key(key),
                padding: const EdgeInsets.symmetric(vertical: 1),
                child: Row(children: [
                  Icon(met ? Icons.check_circle : Icons.radio_button_unchecked, size: 16, color: met ? ok : Theme.of(context).colorScheme.onSurfaceVariant),
                  const SizedBox(width: 6),
                  Flexible(child: Text(text, style: TextStyle(fontSize: 13, color: met ? ok : null))),
                ]),
              );
          return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            rule('pw-rule-length', c.length, 'อย่างน้อย 8 ตัวอักษร'),
            rule('pw-rule-letter', c.letter, 'มีตัวอักษรหรือสัญลักษณ์'),
            rule('pw-rule-digit', c.digit, 'มีตัวเลข'),
          ]);
        },
      );
}


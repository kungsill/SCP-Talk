import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart' hide ConnectionState;
import 'package:flutter/services.dart';
import 'package:livekit_client/livekit_client.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' as rtc;
// SDK injection seam is confined to the diagnostic spike.
// ignore: implementation_imports
import 'package:livekit_client/src/core/engine.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final certificate = await rootBundle.load('assets/lab-cert.pem');
  final context = SecurityContext(withTrustedRoots: true)
    ..setTrustedCertificatesBytes(certificate.buffer.asUint8List());
  HttpOverrides.global = LabHttpOverrides(context);
  runApp(const MaterialApp(home: MeetingLab()));
}

class LabHttpOverrides extends HttpOverrides {
  LabHttpOverrides(this.labContext);
  final SecurityContext labContext;
  @override
  HttpClient createHttpClient(SecurityContext? context) =>
      super.createHttpClient(context ?? labContext);
}

class MeetingLab extends StatefulWidget {
  const MeetingLab({super.key});
  @override
  State<MeetingLab> createState() => _MeetingLabState();
}

class _MeetingLabState extends State<MeetingLab> {
  late final room = Room(
    engine: Engine(
      connectOptions: const ConnectOptions(),
      roomOptions: const RoomOptions(),
      peerConnectionCreate: createPeer,
    ),
  );
  final peers = <rtc.RTCPeerConnection>[];
  final http = HttpClient();
  final events = <String>[];
  late final listener = room.createListener();
  Timer? timer;
  int received = 0;
  String get identity => Platform.isAndroid ? 'android' : 'windows';
  bool busy = false;
  bool mic = false;
  bool camera = false;
  bool sharing = false;
  bool useTls = true;
  bool forceRelay = false;
  bool mediaReady = false;
  String turnHost = '';
  static const projection = MethodChannel('scp_meeting_lab/projection');

  Future<rtc.RTCPeerConnection> createPeer(
    Map<String, dynamic> configuration, [
    Map<String, dynamic> constraints = const {},
  ]) async {
    if (forceRelay) {
      configuration = Map<String, dynamic>.from(configuration);
      configuration['iceTransportPolicy'] = 'relay';
      final servers = (configuration['iceServers'] as List? ?? []).cast<Map>();
      final credentials = servers.where((s) => s['username'] != null).toList();
      if (credentials.isEmpty) throw StateError('TURN credentials missing');
      final host = turnHost;
      configuration['iceServers'] = [
        {
          ...credentials.first,
          'urls': ['turn:$host:17883?transport=udp'],
        },
      ];
    }
    final peer = await rtc.createPeerConnection(configuration, constraints);
    peers.add(peer);
    return peer;
  }

  Future<void> reportIce() async {
    for (final peer in peers) {
      try {
        final stats = await peer.getStats();
        final byId = {for (final stat in stats) stat.id: stat};
        final selected = stats
            .where(
              (s) =>
                  s.type == 'transport' &&
                  s.values['selectedCandidatePairId'] != null,
            )
            .toList();
        final pairs = selected
            .map((s) => byId[s.values['selectedCandidatePairId']])
            .whereType<rtc.StatsReport>()
            .toList();
        if (pairs.isEmpty) {
          pairs.addAll(
            stats.where(
              (s) =>
                  s.type == 'candidate-pair' &&
                  s.values['nominated'] == true &&
                  s.values['state'] == 'succeeded',
            ),
          );
        }
        for (final pair in pairs) {
          final local = byId[pair.values['localCandidateId']];
          if (local != null) {
            await report(
              'ice_path',
              labels: {
                'candidateType': '${local.values['candidateType']}',
                'protocol': '${local.values['protocol']}',
              },
            );
          }
        }
      } catch (_) {
        /* A previous peer may be closed during reconnect. */
      }
    }
  }

  @override
  void initState() {
    super.initState();
    room.addListener(refresh);
    projection.setMethodCallHandler((call) async {
      if (call.method == 'projectionStopped') await stopSharing();
    });
    listener.on<DataReceivedEvent>((event) {
      received++;
      report('data_received');
      refresh();
    });
    listener.on<RoomDisconnectedEvent>((event) async {
      timer?.cancel();
      if (Platform.isAndroid) await projection.invokeMethod<void>('stop');
      if (mounted) {
        setState(() {
          mediaReady = false;
          mic = false;
          camera = false;
          sharing = false;
        });
      }
      await report('disconnected');
    });
    listener.on<TrackUnsubscribedEvent>((event) {
      report('track_unsubscribed', labels: {'source': event.track.source.name});
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => join());
  }

  void refresh() {
    if (mounted) setState(() {});
  }

  Future<void> report(
    String event, {
    Map<String, num> metrics = const {},
    Map<String, String> labels = const {},
  }) async {
    if (mounted) {
      setState(() {
        events.insert(0, event);
        if (events.length > 12) events.removeLast();
      });
    }
    try {
      final request = await http.postUrl(
        Uri.parse('http://127.0.0.1:18781/telemetry'),
      );
      request.headers.contentType = ContentType.json;
      final body = utf8.encode(
        jsonEncode({
          'identity': identity,
          'event': event,
          'peers': room.remoteParticipants.length,
          'received': received,
          ...metrics,
          ...labels,
          'transport': useTls ? 'wss' : 'ws',
          'relayOnly': forceRelay,
        }),
      );
      request.contentLength = body.length;
      request.add(body);
      await (await request.close()).drain<void>();
    } catch (_) {
      /* The local broker may have stopped. */
    }
  }

  Future<void> join() async {
    if (busy || room.connectionState == ConnectionState.connected) return;
    setState(() => busy = true);
    timer?.cancel();
    peers.clear();
    try {
      final request = await http.getUrl(
        Uri.parse(
          'http://127.0.0.1:18781/join?identity=$identity&tls=${useTls ? 1 : 0}',
        ),
      );
      final response = await request.close();
      if (response.statusCode != 200) {
        throw StateError('Join service ${response.statusCode}');
      }
      final data =
          jsonDecode(await utf8.decoder.bind(response).join())
              as Map<String, dynamic>;
      turnHost = data['turnHost'] as String;
      await room.connect(data['url'] as String, data['token'] as String);
      if (mounted) setState(() => mediaReady = true);
      await report('connected');
      timer?.cancel();
      timer = Timer.periodic(const Duration(seconds: 3), (_) async {
        try {
          await room.localParticipant?.publishData(
            utf8.encode('ping:$identity'),
            reliable: true,
          );
        } catch (_) {
          await report('send_failed');
        }
        await reportIce();
        for (final participant in room.remoteParticipants.values) {
          for (final publication in participant.videoTrackPublications) {
            final track = publication.track;
            if (track is RemoteVideoTrack) {
              try {
                final stats = await track.getReceiverStats();
                if (stats != null) {
                  await report(
                    'video_stats',
                    metrics: {
                      'frames': stats.framesDecoded ?? 0,
                      'bytes': stats.bytesReceived ?? 0,
                    },
                    labels: {'source': track.source.name},
                  );
                }
              } catch (_) {
                await report('stats_unavailable');
              }
            }
          }
        }
      });
    } catch (error) {
      await report('join_failed:${error.runtimeType}');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> media(bool audio) async {
    try {
      if (audio) {
        await room.localParticipant?.setMicrophoneEnabled(!mic);
        setState(() => mic = !mic);
      } else {
        await room.localParticipant?.setCameraEnabled(!camera);
        setState(() => camera = !camera);
      }
      await report(audio ? 'microphone_toggled' : 'camera_toggled');
    } catch (error) {
      await report('media_failed:${error.runtimeType}');
    }
  }

  Future<void> stopSharing() async {
    await room.localParticipant?.setScreenShareEnabled(false);
    if (Platform.isAndroid) await projection.invokeMethod<void>('stop');
    if (mounted) setState(() => sharing = false);
    await report('screen_stopped');
  }

  Future<void> startSharing(String? sourceId) async {
    try {
      if (Platform.isAndroid) {
        final allowed = await rtc.Helper.requestCapturePermission();
        if (!allowed) {
          await report('screen_permission_denied');
          return;
        }
        await projection.invokeMethod<void>('start');
      }
      final publication = await room.localParticipant?.setScreenShareEnabled(
        true,
        screenShareCaptureOptions: ScreenShareCaptureOptions(
          sourceId: sourceId,
          maxFrameRate: 10,
        ),
      );
      if (publication == null) throw StateError('No screen publication');
      if (mounted) setState(() => sharing = true);
      await report('screen_started');
    } catch (error) {
      if (Platform.isAndroid) await projection.invokeMethod<void>('stop');
      await report('screen_failed:${error.runtimeType}');
    }
  }

  Future<void> sources() async {
    if (Platform.isAndroid) {
      await startSharing(null); // Android displays MediaProjection consent.
      return;
    }
    try {
      final sources = await rtc.desktopCapturer.getSources(
        types: [rtc.SourceType.Screen, rtc.SourceType.Window],
      );
      await report('screen_sources', metrics: {'sources': sources.length});
      if (!mounted) return;
      final selected = await showDialog<String>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Select a screen or window to share'),
          content: SizedBox(
            width: 420,
            child: ListView(
              shrinkWrap: true,
              children: sources
                  .map(
                    (s) => ListTile(
                      title: Text(s.name),
                      onTap: () => Navigator.pop(context, s.id),
                    ),
                  )
                  .toList(),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('Close'),
            ),
          ],
        ),
      );
      if (selected != null) await startSharing(selected);
    } catch (error) {
      await report('sources_failed:${error.runtimeType}');
    }
  }

  @override
  void dispose() {
    timer?.cancel();
    room.removeListener(refresh);
    listener.dispose();
    room.dispose();
    http.close(force: true);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tracks = room.remoteParticipants.values
        .expand((p) => p.videoTrackPublications)
        .map((p) => p.track)
        .whereType<VideoTrack>()
        .toList();
    final connected =
        mediaReady && room.connectionState == ConnectionState.connected;
    return Scaffold(
      appBar: AppBar(title: const Text('SCP Meeting Lab — Phase 0')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const Text('Isolated test room • not connected to SCP Talk accounts'),
          const SizedBox(height: 16),
          SwitchListTile(
            title: const Text('TLS / WSS (lab certificate)'),
            value: useTls,
            onChanged: connected || busy
                ? null
                : (value) => setState(() => useTls = value),
          ),
          SwitchListTile(
            title: const Text('Force TURN relay (UDP)'),
            value: forceRelay,
            onChanged: connected || busy
                ? null
                : (value) => setState(() => forceRelay = value),
          ),
          Text(
            '$identity | ${busy ? 'establishing media' : room.connectionState.name}',
            style: Theme.of(context).textTheme.headlineSmall,
          ),
          Text(
            'Remote participants: ${room.remoteParticipants.length} • Data packets received: $received',
          ),
          const SizedBox(height: 16),
          Wrap(
            spacing: 12,
            runSpacing: 12,
            children: [
              FilledButton(
                onPressed: busy || connected ? null : join,
                child: const Text('Join / Retry'),
              ),
              OutlinedButton(
                onPressed: connected ? () => media(true) : null,
                child: Text(mic ? 'Mute microphone' : 'Enable microphone'),
              ),
              OutlinedButton(
                onPressed: connected ? () => media(false) : null,
                child: Text(camera ? 'Disable camera' : 'Enable camera'),
              ),
              OutlinedButton(
                onPressed: () async {
                  timer?.cancel();
                  if (sharing) await stopSharing();
                  await room.disconnect();
                },
                child: const Text('Leave'),
              ),
              OutlinedButton(
                onPressed: connected ? (sharing ? stopSharing : sources) : null,
                child: Text(sharing ? 'Stop sharing' : 'Share screen'),
              ),
            ],
          ),
          const SizedBox(height: 16),
          const Text(
            'Microphone and camera start OFF. Enable manually to test hardware. Emulator data-channel success does not verify audio/video quality.',
          ),
          for (final track in tracks)
            SizedBox(height: 280, child: VideoTrackRenderer(track)),
          const Divider(),
          ...events.map((e) => Text(e)),
        ],
      ),
    );
  }
}

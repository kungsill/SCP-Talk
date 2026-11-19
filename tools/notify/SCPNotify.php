<?php
// Server-side PHP 8+ with cURL. Never expose the app token to browser code.
final class SCPNotify
{
    private string $baseURL;
    private string $token;

    public function __construct(string $baseURL, string $token)
    {
        if (parse_url($baseURL, PHP_URL_SCHEME) !== 'https' || !str_starts_with($token, 'scpn_')) {
            throw new InvalidArgumentException('HTTPS URL and SCP Notify app token required');
        }
        $this->baseURL = rtrim($baseURL, '/');
        $this->token = $token;
    }

    private function call(string $method, string $path, ?array $data = null): array
    {
        $ch = curl_init($this->baseURL . '/api/v1/notify' . $path);
        if ($ch === false) {
            throw new RuntimeException('Cannot initialize cURL');
        }
        $options = [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 15,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $this->token, 'Content-Type: application/json'],
        ];
        if ($data !== null) {
            $options[CURLOPT_POSTFIELDS] = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
        }
        curl_setopt_array($ch, $options);
        $raw = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $failure = curl_error($ch);
        curl_close($ch);
        if ($raw === false) {
            throw new RuntimeException('SCP Notify connection failed: ' . $failure);
        }
        $result = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        if ($status < 200 || $status >= 300) {
            throw new RuntimeException($result['error']['message'] ?? 'SCP Notify request failed', $status);
        }
        return $result;
    }

    // Read externalId from your authenticated session, not from browser input.
    public function connect(string $externalId): array
    {
        return $this->call('POST', '/connections', ['externalId' => $externalId]);
    }

    public function status(string $connectionId): array
    {
        return $this->call('GET', '/connections/' . rawurlencode($connectionId));
    }

    public function send(string $recipientId, string $eventId, string $title, string $body = '', string $url = ''): array
    {
        return $this->call('POST', '/send', compact('recipientId', 'eventId', 'title', 'body', 'url'));
    }
}

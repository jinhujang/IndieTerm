'use strict';
const { tx, tf } = require('../i18n');
// 패킷 해석기: 목록용 요약(출발지, 목적지, 프로토콜, 정보)과 상세 보기용 계층 정보를 만든다.
// 장비 초기 설정·장애 확인에 자주 쓰는 프로토콜(ARP, STP, LLDP, CDP, DHCP, DNS, ICMP, TCP/UDP 등)을 다룬다.

const LINKTYPE = { NULL: 0, ETHERNET: 1, RAW: 101, RAW_BSD: 12, RAW14: 14, LOOP: 108, SLL: 113, SLL2: 276 };

const ETHERTYPES = {
  0x0800: 'IPv4', 0x0806: 'ARP', 0x86dd: 'IPv6', 0x8100: 'VLAN', 0x88a8: 'QinQ', 0x88cc: 'LLDP', 0x8809: 'LACP',
  0x888e: 'EAPOL', 0x8863: 'PPPoE-D', 0x8864: 'PPPoE', 0x8847: 'MPLS', 0x8848: 'MPLS', 0x88f7: 'PTP', 0x8035: 'RARP',
  0x9000: 'LOOP', 0x893a: 'IEEE1905', 0x88e5: 'MACsec', 0x22f0: 'AVTP', 0x88b8: 'GOOSE', 0x88ba: 'SV',
};
const IP_PROTOS = {
  1: 'ICMP', 2: 'IGMP', 4: 'IPIP', 6: 'TCP', 17: 'UDP', 41: 'IPv6', 47: 'GRE', 50: 'ESP', 51: 'AH', 58: 'ICMPv6',
  89: 'OSPF', 103: 'PIM', 112: 'VRRP', 132: 'SCTP',
};
const TCP_PORTS = {
  20: 'FTP-DATA', 21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 80: 'HTTP', 110: 'POP3', 111: 'RPC', 135: 'MSRPC',
  139: 'NetBIOS', 143: 'IMAP', 179: 'BGP', 389: 'LDAP', 443: 'TLS', 445: 'SMB', 465: 'SMTPS', 502: 'Modbus', 514: 'RSH',
  587: 'SMTP', 636: 'LDAPS', 830: 'NETCONF', 873: 'rsync', 993: 'IMAPS', 995: 'POP3S', 1433: 'MSSQL', 1521: 'Oracle',
  1883: 'MQTT', 2049: 'NFS', 3306: 'MySQL', 3389: 'RDP', 5432: 'PostgreSQL', 5900: 'VNC', 5985: 'WinRM', 6379: 'Redis',
  8080: 'HTTP', 8443: 'TLS', 9100: 'JetDirect', 102: 'S7comm', 44818: 'EtherNet/IP',
};
const UDP_PORTS = {
  53: 'DNS', 67: 'DHCP', 68: 'DHCP', 69: 'TFTP', 123: 'NTP', 137: 'NBNS', 138: 'NetBIOS', 161: 'SNMP', 162: 'SNMP-Trap',
  500: 'ISAKMP', 514: 'Syslog', 520: 'RIP', 546: 'DHCPv6', 547: 'DHCPv6', 1812: 'RADIUS', 1813: 'RADIUS', 1900: 'SSDP',
  3478: 'STUN', 4500: 'IPsec-NAT', 4789: 'VXLAN', 5060: 'SIP', 5353: 'mDNS', 5355: 'LLMNR', 1645: 'RADIUS', 1646: 'RADIUS',
  2055: 'NetFlow', 6343: 'sFlow', 9995: 'NetFlow', 3702: 'WS-Discovery', 49: 'TACACS', 1985: 'HSRP', 443: 'QUIC',
};
const ICMP_TYPES = {
  0: 'Echo reply', 3: 'Destination unreachable', 4: 'Source quench', 5: 'Redirect', 8: 'Echo request', 9: 'Router advertisement',
  10: 'Router solicitation', 11: 'Time exceeded', 12: 'Parameter problem', 13: 'Timestamp', 14: 'Timestamp reply',
};
const ICMP_UNREACH = {
  0: 'Network unreachable', 1: 'Host unreachable', 2: 'Protocol unreachable', 3: 'Port unreachable', 4: 'Fragmentation needed',
  5: 'Source route failed', 9: 'Network prohibited', 10: 'Host prohibited', 13: 'Communication prohibited',
};
const ICMP6_TYPES = {
  1: 'Destination unreachable', 2: 'Packet too big', 3: 'Time exceeded', 4: 'Parameter problem', 128: 'Echo request', 129: 'Echo reply',
  130: 'MLD query', 131: 'MLD report', 132: 'MLD done', 133: 'Router solicitation', 134: 'Router advertisement',
  135: 'Neighbor solicitation', 136: 'Neighbor advertisement', 137: 'Redirect', 143: 'MLDv2 report',
};
const DHCP_TYPES = { 1: 'Discover', 2: 'Offer', 3: 'Request', 4: 'Decline', 5: 'ACK', 6: 'NAK', 7: 'Release', 8: 'Inform' };
const DNS_TYPES = { 1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 65: 'HTTPS', 255: 'ANY' };

const hex2 = (n) => n.toString(16).padStart(2, '0');
const hex4 = (n) => '0x' + n.toString(16).padStart(4, '0');
const mac = (b, o) => (o + 6 <= b.length ? [0, 1, 2, 3, 4, 5].map((i) => hex2(b[o + i])).join(':') : '?');
const ip4 = (b, o) => (o + 4 <= b.length ? `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}` : '?');
function ip6(b, o) {
  if (o + 16 > b.length) return '?';
  const parts = [];
  for (let i = 0; i < 8; i++) parts.push(((b[o + i * 2] << 8) | b[o + i * 2 + 1]).toString(16));
  // 가장 긴 0 연속 구간을 :: 로 줄인다.
  let best = -1; let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (parts[i] !== '0') { i++; continue; }
    let j = i; while (j < 8 && parts[j] === '0') j++;
    if (j - i > bestLen && j - i > 1) { best = i; bestLen = j - i; }
    i = j;
  }
  if (best < 0) return parts.join(':');
  return `${parts.slice(0, best).join(':')}::${parts.slice(best + bestLen).join(':')}`;
}
const u16 = (b, o) => (o + 2 <= b.length ? (b[o] << 8) | b[o + 1] : 0);
const u32 = (b, o) => (o + 4 <= b.length ? ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) : 0);
const ascii = (b, o, n) => {
  let s = '';
  for (let i = o; i < Math.min(b.length, o + n); i++) s += b[i] >= 32 && b[i] < 127 ? String.fromCharCode(b[i]) : '.';
  return s;
};
const text = (b, o, n) => Buffer.from(b.subarray(o, Math.min(b.length, o + n))).toString('utf8').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '.');
const MAC_BCAST = 'ff:ff:ff:ff:ff:ff';

const TAG_PREFIX = [
  ['Ethernet', 'eth'], ['IEEE 802.3', 'eth'], ['802.1Q', 'vlan'], ['Internet Protocol Version 4', 'ip'], ['Internet Protocol Version 6', 'ipv6'],
  ['IPv6 extension', 'ipv6'], ['Transmission Control', 'tcp'], ['User Datagram', 'udp'], ['Internet Control Message Protocol v6', 'icmpv6'],
  ['Internet Control Message', 'icmp'], ['Address Resolution', 'arp'], ['Spanning Tree', 'stp'], ['Link Layer Discovery', 'lldp'],
  ['Cisco Discovery', 'cdp'], ['Domain Name', 'dns'], ['Dynamic Host', 'dhcp'], ['Hypertext', 'http'], ['Transport Layer Security', 'tls'],
  ['Logical-Link', 'llc'], ['Linux cooked', 'sll'], ['Loopback', 'null'],
];
function tagFor(title) {
  for (const [p, t] of TAG_PREFIX) if (title.startsWith(p)) return t;
  return title.split(/[\s,(]/)[0].toLowerCase();
}

class Ctx {
  constructor(detail) {
    this.detail = detail;
    this.layers = [];
    this.tags = [];
    this.src = ''; this.dst = ''; this.proto = ''; this.info = '';
    this.sport = 0; this.dport = 0; this.warn = false;
    this.tcp = null;
  }
  layer(title, start, len) {
    this.tags.push(tagFor(title));
    if (!this.detail) return { f() { return this; } };
    const L = { title, start, len, fields: [], f(name, value) { this.fields.push([name, String(value)]); return this; } };
    this.layers.push(L);
    return L;
  }
}

function dissect(data, linktype, detail = false) {
  const b = data;
  const c = new Ctx(detail);
  try {
    switch (linktype) {
      case LINKTYPE.ETHERNET: ethernet(b, 0, c); break;
      case LINKTYPE.SLL: sll(b, c); break;
      case LINKTYPE.SLL2: sll2(b, c); break;
      case LINKTYPE.NULL: case LINKTYPE.LOOP: {
        const fam = b.length >= 4 ? (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) : 0;
        const famBE = u32(b, 0);
        const f = fam > 0xffff ? famBE : fam;
        c.layer('Loopback', 0, 4).f('Family', f);
        if (f === 2) ipv4(b, 4, c); else if (f === 24 || f === 28 || f === 30 || f === 10) ipv6(b, 4, c);
        break;
      }
      case LINKTYPE.RAW: case LINKTYPE.RAW_BSD: case LINKTYPE.RAW14:
        if ((b[0] >> 4) === 4) ipv4(b, 0, c); else if ((b[0] >> 4) === 6) ipv6(b, 0, c);
        break;
      default:
        c.proto = `DLT ${linktype}`;
    }
  } catch (e) {
    c.info = (c.info ? c.info + ' ' : '') + tf`[해석 오류: ${e.message}]`;
    c.warn = true;
  }
  if (!c.proto) c.proto = 'Data';
  return {
    src: c.src, dst: c.dst, proto: c.proto, info: c.info, tags: [...new Set([...c.tags, c.proto.toLowerCase()])].join(' '),
    sport: c.sport, dport: c.dport, warn: c.warn, vlan: c.vlan, tcp: c.tcp, layers: detail ? c.layers : undefined,
  };
}

function sll(b, c) {
  const pt = u16(b, 0); const alen = u16(b, 4); const proto = u16(b, 14);
  const types = { 0: tx('나에게'), 1: tx('브로드캐스트'), 2: tx('멀티캐스트'), 3: tx('다른 호스트로'), 4: tx('내가 보냄') };
  c.layer('Linux cooked capture', 0, 16).f('Packet type', types[pt] || pt).f('Source', alen === 6 ? mac(b, 6) : '-').f('Protocol', hex4(proto));
  if (alen === 6) { c.src = mac(b, 6); }
  ethertype(b, 16, proto, c);
}

function sll2(b, c) {
  const proto = u16(b, 0); const alen = b[11];
  c.layer('Linux cooked capture v2', 0, 20).f('Protocol', hex4(proto)).f('Interface index', u32(b, 4)).f('Source', alen === 6 ? mac(b, 12) : '-');
  if (alen === 6) c.src = mac(b, 12);
  ethertype(b, 20, proto, c);
}

function ethernet(b, o, c) {
  const dst = mac(b, o); const src = mac(b, o + 6);
  let type = u16(b, o + 12);
  c.src = src; c.dst = dst === MAC_BCAST ? 'Broadcast' : dst;
  if (type <= 1500) {
    const L = c.layer('IEEE 802.3 Ethernet', o, 14).f('Destination', dst).f('Source', src).f('Length', type);
    return llc(b, o + 14, type, c, dst, L);
  }
  c.layer('Ethernet II', o, 14).f('Destination', dst).f('Source', src).f('Type', `${ETHERTYPES[type] || 'Unknown'} (${hex4(type)})`);
  ethertype(b, o + 14, type, c, dst);
}

function ethertype(b, o, type, c, dstMac) {
  if (type === 0x8100 || type === 0x88a8) {
    const tci = u16(b, o); const inner = u16(b, o + 2);
    c.layer(`802.1Q VLAN ${tci & 0xfff}`, o, 4).f('Priority', tci >> 13).f('DEI', (tci >> 12) & 1).f('VLAN ID', tci & 0xfff).f('Type', `${ETHERTYPES[inner] || 'Unknown'} (${hex4(inner)})`);
    c.vlan = tci & 0xfff;
    return ethertype(b, o + 4, inner, c, dstMac);
  }
  switch (type) {
    case 0x0800: return ipv4(b, o, c);
    case 0x86dd: return ipv6(b, o, c);
    case 0x0806: return arp(b, o, c);
    case 0x88cc: return lldp(b, o, c);
    case 0x8809: c.proto = (b[o] === 1) ? 'LACP' : 'Slow'; c.info = b[o] === 1 ? 'Link Aggregation Control Protocol' : `Slow protocol subtype ${b[o]}`; c.layer(c.proto, o, b.length - o); return;
    case 0x888e: c.proto = 'EAPOL'; c.info = tx('802.1X 인증'); c.layer('802.1X Authentication', o, b.length - o); return;
    default:
      c.proto = ETHERTYPES[type] || hex4(type);
      c.info = `EtherType ${hex4(type)}`;
      c.layer(c.proto, o, b.length - o);
  }
}

function llc(b, o, len, c, dstMac) {
  const dsap = b[o]; const ssap = b[o + 1]; const ctrl = b[o + 2];
  if (dsap === 0x42 && ssap === 0x42) { c.layer('Logical-Link Control', o, 3).f('DSAP', '0x42 STP').f('SSAP', '0x42 STP'); return stp(b, o + 3, c); }
  if (dsap === 0xaa && ssap === 0xaa) {
    const oui = (b[o + 3] << 16) | (b[o + 4] << 8) | b[o + 5]; const pid = u16(b, o + 6);
    c.layer('Logical-Link Control (SNAP)', o, 8).f('OUI', `0x${oui.toString(16).padStart(6, '0')}`).f('PID', hex4(pid));
    if (oui === 0x00000c && pid === 0x2000) return cdp(b, o + 8, c);
    if (oui === 0x00000c && (pid === 0x010b || pid === 0x0109)) { c.proto = 'PVST+'; return stp(b, o + 8, c, 'PVST+'); }
    if (oui === 0x00000c && pid === 0x2004) { c.proto = 'DTP'; c.info = 'Dynamic Trunking Protocol'; return; }
    if (oui === 0x00000c && pid === 0x2003) { c.proto = 'VTP'; c.info = 'VLAN Trunking Protocol'; return; }
    if (oui === 0 && pid) return ethertype(b, o + 8, pid, c, dstMac);
    c.proto = 'SNAP'; c.info = `OUI 0x${oui.toString(16)} PID ${hex4(pid)}`;
    return;
  }
  c.layer('Logical-Link Control', o, 3).f('DSAP', `0x${hex2(dsap)}`).f('SSAP', `0x${hex2(ssap)}`).f('Control', `0x${hex2(ctrl)}`);
  c.proto = 'LLC'; c.info = `DSAP 0x${hex2(dsap)} SSAP 0x${hex2(ssap)}`;
}

function bridgeId(b, o) {
  const prio = u16(b, o);
  return `${prio & 0xf000}/${prio & 0x0fff}/${mac(b, o + 2)}`;
}

function stp(b, o, c, name) {
  const ver = b[o + 2]; const type = b[o + 3];
  const vname = { 0: 'STP', 2: 'RSTP', 3: 'MSTP' }[ver] || `v${ver}`;
  c.proto = name || vname;
  if (type === 0x80) { c.info = 'Topology Change Notification'; c.layer(`Spanning Tree (${vname})`, o, 4).f('BPDU type', 'TCN'); return; }
  const flags = b[o + 4];
  const root = bridgeId(b, o + 5); const cost = u32(b, o + 13); const bridge = bridgeId(b, o + 17); const port = u16(b, o + 25);
  const L = c.layer(`Spanning Tree (${vname})`, o, Math.min(b.length - o, 36));
  L.f('Protocol version', vname).f('BPDU type', type === 0 ? 'Configuration' : type === 2 ? 'RST/MST' : type)
    .f('Flags', `0x${hex2(flags)}${flags & 1 ? ' TC' : ''}${flags & 0x80 ? ' TCA' : ''}`)
    .f('Root bridge', root).f('Root path cost', cost).f('Bridge', bridge).f('Port', hex4(port))
    .f('Message age', u16(b, o + 27) / 256).f('Max age', u16(b, o + 29) / 256).f('Hello time', u16(b, o + 31) / 256).f('Forward delay', u16(b, o + 33) / 256);
  if (ver >= 2) {
    const role = ['Unknown', 'Alternate/Backup', 'Root', 'Designated'][(flags >> 2) & 3];
    const st = [(flags & 0x10) ? 'Learning' : '', (flags & 0x20) ? 'Forwarding' : ''].filter(Boolean).join(', ') || 'Discarding';
    L.f('Port role', role).f('Port state', st);
  }
  c.info = `${flags & 1 ? 'TC + ' : ''}Root = ${root}  Cost = ${cost}  Port = ${hex4(port)}`;
}

function lldp(b, o, c) {
  c.proto = 'LLDP';
  const L = c.layer('Link Layer Discovery Protocol', o, b.length - o);
  const info = {};
  let p = o;
  for (let n = 0; n < 64 && p + 2 <= b.length; n++) {
    const h = u16(b, p); const t = h >> 9; const len = h & 0x1ff; const v = p + 2;
    if (t === 0) break;
    const str = () => text(b, v, len);
    const idStr = () => { const st = b[v]; return (st === 4 && len === 7) ? mac(b, v + 1) : (st === 5 && b[v + 1] === 1 && len >= 6) ? ip4(b, v + 2) : text(b, v + 1, len - 1); };
    switch (t) {
      case 1: info.chassis = idStr(); L.f('Chassis ID', info.chassis); break;
      case 2: info.port = idStr(); L.f('Port ID', info.port); break;
      case 3: L.f('Time to live', tf`${u16(b, v)}초`); break;
      case 4: info.pdesc = str(); L.f('Port description', info.pdesc); break;
      case 5: info.name = str(); L.f('System name', info.name); break;
      case 6: L.f('System description', str()); break;
      case 7: L.f('Capabilities', hex4(u16(b, v)) + ' / enabled ' + hex4(u16(b, v + 2))); break;
      case 8: { const alen = b[v]; const sub = b[v + 1]; L.f('Management address', sub === 1 && alen === 5 ? ip4(b, v + 2) : sub === 6 ? mac(b, v + 2) : tx('(기타)')); break; }
      case 127: {
        const oui = (b[v] << 16) | (b[v + 1] << 8) | b[v + 2]; const sub = b[v + 3];
        if (oui === 0x0080c2 && sub === 1) L.f('Port VLAN ID', u16(b, v + 4));
        else if (oui === 0x0080c2 && sub === 3) L.f('VLAN name', `${u16(b, v + 4)} ${text(b, v + 7, b[v + 6])}`);
        else L.f('Organization specific', `OUI 0x${oui.toString(16).padStart(6, '0')} subtype ${sub}`);
        break;
      }
      default: L.f(`TLV ${t}`, `${len} bytes`);
    }
    p = v + len;
  }
  c.info = [info.name ? `System Name = ${info.name}` : `Chassis = ${info.chassis || '?'}`, `Port = ${info.port || '?'}`, info.pdesc ? `(${info.pdesc})` : ''].filter(Boolean).join('  ');
}

function cdp(b, o, c) {
  c.proto = 'CDP';
  const L = c.layer('Cisco Discovery Protocol', o, b.length - o).f('Version', b[o]).f('TTL', tf`${b[o + 1]}초`);
  const info = {};
  let p = o + 4;
  for (let n = 0; n < 64 && p + 4 <= b.length; n++) {
    const t = u16(b, p); const len = u16(b, p + 2);
    if (len < 4) break;
    const v = p + 4; const vl = len - 4;
    switch (t) {
      case 1: info.dev = text(b, v, vl); L.f('Device ID', info.dev); break;
      case 2: {
        const cnt = u32(b, v); let q = v + 4; const addrs = [];
        for (let i = 0; i < cnt && i < 8 && q + 2 < p + len; i++) {
          const pl = b[q + 1]; const al = u16(b, q + 2 + pl);
          if (pl === 1 && b[q + 2] === 0xcc && al === 4) addrs.push(ip4(b, q + 4 + pl));
          q += 4 + pl + al;
        }
        L.f('Addresses', addrs.join(', ') || '-'); break;
      }
      case 3: info.port = text(b, v, vl); L.f('Port ID', info.port); break;
      case 4: L.f('Capabilities', `0x${u32(b, v).toString(16)}`); break;
      case 5: L.f('Software version', text(b, v, vl).split('\n')[0]); break;
      case 6: info.plat = text(b, v, vl); L.f('Platform', info.plat); break;
      case 10: L.f('Native VLAN', u16(b, v)); break;
      case 11: L.f('Duplex', b[v] ? 'Full' : 'Half'); break;
      case 0x16: L.f('Management address', tx('(있음)')); break;
      default: break;
    }
    p += len;
  }
  c.info = `Device ID: ${info.dev || '?'}  Port ID: ${info.port || '?'}${info.plat ? `  Platform: ${info.plat}` : ''}`;
}

function arp(b, o, c) {
  const op = u16(b, o + 6);
  const sha = mac(b, o + 8); const spa = ip4(b, o + 14); const tha = mac(b, o + 18); const tpa = ip4(b, o + 24);
  c.proto = 'ARP';
  c.layer(`Address Resolution Protocol (${op === 1 ? 'request' : op === 2 ? 'reply' : op})`, o, 28)
    .f('Opcode', op === 1 ? 'request (1)' : op === 2 ? 'reply (2)' : op)
    .f('Sender MAC', sha).f('Sender IP', spa).f('Target MAC', tha).f('Target IP', tpa);
  if (op === 1) c.info = spa === tpa ? `Gratuitous ARP for ${spa}` : spa === '0.0.0.0' ? tf`ARP Probe: ${tpa} 사용 중인지 확인` : `Who has ${tpa}? Tell ${spa}`;
  else if (op === 2) c.info = `${spa} is at ${sha}`;
  else c.info = `opcode ${op}`;
}

function ipv4(b, o, c) {
  const ihl = (b[o] & 15) * 4; const tot = u16(b, o + 2); const id = u16(b, o + 4);
  const ff = u16(b, o + 6); const df = !!(ff & 0x4000); const mf = !!(ff & 0x2000); const off = (ff & 0x1fff) * 8;
  const ttl = b[o + 8]; const proto = b[o + 9];
  const src = ip4(b, o + 12); const dst = ip4(b, o + 16);
  c.src = src; c.dst = dst;
  c.layer(`Internet Protocol Version 4, Src: ${src}, Dst: ${dst}`, o, ihl)
    .f('Header length', `${ihl} bytes`).f('DSCP', b[o + 1] >> 2).f('Total length', tot).f('Identification', hex4(id))
    .f('Flags', `${df ? "Don't fragment" : ''}${mf ? ' More fragments' : ''}` || '0').f('Fragment offset', off)
    .f('Time to live', ttl).f('Protocol', `${IP_PROTOS[proto] || proto} (${proto})`).f('Header checksum', hex4(u16(b, o + 10)))
    .f('Source', src).f('Destination', dst);
  const end = Math.min(b.length, tot ? o + tot : b.length);
  if (off > 0) { c.proto = 'IPv4'; c.info = `Fragment (id=${hex4(id)}, offset=${off}) ${IP_PROTOS[proto] || proto}`; return; }
  ip4payload(b, o + ihl, end, proto, c, ttl);
  if (mf) c.info += tf` [조각난 패킷 id=${hex4(id)}]`;
}

function ipv6(b, o, c) {
  const plen = u16(b, o + 4); let nh = b[o + 6]; const hl = b[o + 7];
  const src = ip6(b, o + 8); const dst = ip6(b, o + 24);
  c.src = src; c.dst = dst;
  c.layer(`Internet Protocol Version 6, Src: ${src}, Dst: ${dst}`, o, 40)
    .f('Traffic class', `0x${(((b[o] & 15) << 4) | (b[o + 1] >> 4)).toString(16)}`).f('Payload length', plen)
    .f('Next header', `${IP_PROTOS[nh] || nh} (${nh})`).f('Hop limit', hl).f('Source', src).f('Destination', dst);
  let p = o + 40;
  const end = Math.min(b.length, o + 40 + plen);
  for (let i = 0; i < 8 && [0, 43, 60, 51].includes(nh) && p + 2 <= end; i++) {
    const len = nh === 51 ? (b[p + 1] + 2) * 4 : (b[p + 1] + 1) * 8;
    c.layer(`IPv6 extension header ${nh}`, p, len);
    nh = b[p]; p += len;
  }
  if (nh === 44) { c.proto = 'IPv6'; c.info = 'IPv6 fragment'; return; }
  ip4payload(b, p, end, nh, c, hl);
}

function ip4payload(b, o, end, proto, c, ttl) {
  switch (proto) {
    case 6: return tcp(b, o, end, c);
    case 17: return udp(b, o, end, c);
    case 1: return icmp(b, o, end, c, ttl);
    case 58: return icmp6(b, o, end, c);
    case 2: {
      const t = b[o]; const names = { 0x11: 'Membership Query', 0x12: 'v1 Report', 0x16: 'v2 Report', 0x17: 'Leave Group', 0x22: 'v3 Report' };
      c.proto = 'IGMP'; c.info = `${names[t] || `type 0x${hex2(t)}`}${t !== 0x22 && u32(b, o + 4) ? ` ${ip4(b, o + 4)}` : ''}`;
      c.layer('Internet Group Management Protocol', o, end - o).f('Type', names[t] || t);
      return;
    }
    case 89: {
      const t = b[o + 1]; const names = { 1: 'Hello', 2: 'DB Description', 3: 'LS Request', 4: 'LS Update', 5: 'LS Acknowledge' };
      c.proto = 'OSPF'; c.info = `${names[t] || t} Packet, Router ${ip4(b, o + 4)}, Area ${ip4(b, o + 8)}`;
      c.layer('Open Shortest Path First', o, end - o).f('Version', b[o]).f('Type', names[t] || t).f('Router ID', ip4(b, o + 4)).f('Area ID', ip4(b, o + 8));
      return;
    }
    case 112: c.proto = 'VRRP'; c.info = `Announcement VRID=${b[o + 1]} Prio=${b[o + 2]}`; c.layer('Virtual Router Redundancy Protocol', o, end - o).f('VRID', b[o + 1]).f('Priority', b[o + 2]); return;
    case 47: c.proto = 'GRE'; c.info = `Encapsulated ${hex4(u16(b, o + 2))}`; c.layer('Generic Routing Encapsulation', o, 4); return;
    case 50: c.proto = 'ESP'; c.info = `SPI=0x${u32(b, o).toString(16)}`; c.layer('Encapsulating Security Payload', o, end - o); return;
    default: c.proto = IP_PROTOS[proto] || `IP proto ${proto}`; c.info = `${end - o} bytes`;
  }
}

function icmp(b, o, end, c) {
  const t = b[o]; const code = b[o + 1];
  c.proto = 'ICMP';
  const L = c.layer('Internet Control Message Protocol', o, end - o).f('Type', `${t} (${ICMP_TYPES[t] || '?'})`).f('Code', code);
  let info = ICMP_TYPES[t] || `Type ${t}`;
  if (t === 0 || t === 8) { L.f('Identifier', u16(b, o + 4)).f('Sequence', u16(b, o + 6)); info += `  id=${hex4(u16(b, o + 4))}, seq=${u16(b, o + 6)}`; }
  if (t === 3) { info += ` (${ICMP_UNREACH[code] || `code ${code}`})`; c.warn = true; }
  if (t === 11) { info += code === 0 ? ' (TTL exceeded in transit)' : ' (fragment reassembly)'; c.warn = true; }
  if (t === 5) info += ` → gateway ${ip4(b, o + 4)}`;
  c.info = info;
}

function icmp6(b, o, end, c) {
  const t = b[o];
  c.proto = 'ICMPv6';
  const L = c.layer('Internet Control Message Protocol v6', o, end - o).f('Type', `${t} (${ICMP6_TYPES[t] || '?'})`).f('Code', b[o + 1]);
  let info = ICMP6_TYPES[t] || `Type ${t}`;
  if (t === 135 || t === 136) { const tgt = ip6(b, o + 8); L.f('Target', tgt); info += ` for ${tgt}`; }
  if (t === 128 || t === 129) info += `  id=${hex4(u16(b, o + 4))}, seq=${u16(b, o + 6)}`;
  if (t >= 1 && t <= 4) c.warn = true;
  c.info = info;
}

function tcp(b, o, end, c) {
  const sp = u16(b, o); const dp = u16(b, o + 2); const seq = u32(b, o + 4); const ack = u32(b, o + 8);
  const hl = (b[o + 12] >> 4) * 4; const fl = b[o + 13] | ((b[o + 12] & 1) << 8); const win = u16(b, o + 14);
  const names = [['FIN', 1], ['SYN', 2], ['RST', 4], ['PSH', 8], ['ACK', 16], ['URG', 32], ['ECE', 64], ['CWR', 128]];
  const flags = names.filter(([, v]) => fl & v).map(([n]) => n);
  const order = ['SYN', 'FIN', 'RST', 'PSH', 'ACK', 'URG', 'ECE', 'CWR'];
  flags.sort((a, z) => order.indexOf(a) - order.indexOf(z));
  const plen = Math.max(0, end - o - hl);
  c.sport = sp; c.dport = dp;
  c.tcp = { seq, ack, flags: fl, off: o + hl, len: Math.max(0, Math.min(plen, b.length - o - hl)), src: c.src, dst: c.dst, sport: sp, dport: dp };
  c.proto = 'TCP';
  c.layer(`Transmission Control Protocol, Src Port: ${sp}, Dst Port: ${dp}, Len: ${plen}`, o, hl)
    .f('Source port', sp).f('Destination port', dp).f('Sequence number', seq).f('Acknowledgment number', ack)
    .f('Header length', `${hl} bytes`).f('Flags', `0x${fl.toString(16).padStart(3, '0')} [${flags.join(', ')}]`).f('Window', win)
    .f('Checksum', hex4(u16(b, o + 16))).f('Payload', `${plen} bytes`);
  if (fl & 4) c.warn = true;
  c.info = `${sp} → ${dp} [${flags.join(', ')}] Seq=${seq}${fl & 16 ? ` Ack=${ack}` : ''} Win=${win} Len=${plen}`;
  if (plen > 0) app(b, o + hl, end, sp, dp, c, TCP_PORTS, true);
}

function udp(b, o, end, c) {
  const sp = u16(b, o); const dp = u16(b, o + 2); const len = u16(b, o + 4);
  c.sport = sp; c.dport = dp;
  c.proto = 'UDP';
  c.layer(`User Datagram Protocol, Src Port: ${sp}, Dst Port: ${dp}`, o, 8).f('Source port', sp).f('Destination port', dp).f('Length', len).f('Checksum', hex4(u16(b, o + 6)));
  c.info = `${sp} → ${dp} Len=${Math.max(0, len - 8)}`;
  app(b, o + 8, Math.min(end, o + Math.max(8, len)), sp, dp, c, UDP_PORTS, false);
}

function app(b, o, end, sp, dp, c, table, isTcp) {
  const name = table[dp] || table[sp] || (isTcp ? null : null);
  const n = end - o;
  if (n <= 0) return;
  const head = ascii(b, o, Math.min(n, 200));
  // 포트와 상관없이 내용으로 알아볼 수 있는 것
  if (isTcp && /^SSH-\d/.test(head)) { c.proto = 'SSH'; c.info = `Protocol (${head.split('.').join('.').replace(/\.+$/, '').slice(0, 80)})`; c.layer('SSH Protocol', o, n).f('Banner', head.slice(0, 120)); return; }
  if (isTcp && /^(GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH|CONNECT) \S+ HTTP\/1\.[01]/.test(head)) { httpLayer(b, o, n, c, head); return; }
  if (isTcp && /^HTTP\/1\.[01] \d{3}/.test(head)) { httpLayer(b, o, n, c, head); return; }
  if (isTcp && b[o] === 0x16 && b[o + 1] === 3 && b[o + 5] === 1) { tlsHello(b, o, end, c); return; }
  if (isTcp && b[o] >= 0x14 && b[o] <= 0x17 && b[o + 1] === 3 && (name === 'TLS' || name === 'LDAPS' || name === 'IMAPS' || name === 'POP3S' || name === 'SMTPS' || dp === 8443 || sp === 8443)) {
    const types = { 0x14: 'Change Cipher Spec', 0x15: 'Alert', 0x16: 'Handshake', 0x17: 'Application Data' };
    c.proto = 'TLS'; c.info = types[b[o]] || 'TLS'; c.layer('Transport Layer Security', o, n).f('Content type', types[b[o]]).f('Version', `0x${hex2(b[o + 1])}${hex2(b[o + 2])}`);
    return;
  }
  if (!name) return;
  switch (name) {
    case 'DNS': case 'mDNS': case 'LLMNR': return dns(b, isTcp ? o + 2 : o, end, c, name);
    case 'DHCP': return dhcp(b, o, end, c);
    case 'NTP': { const mode = b[o] & 7; c.proto = 'NTP'; c.info = `NTP Version ${(b[o] >> 3) & 7}, ${['reserved', 'symmetric active', 'symmetric passive', 'client', 'server', 'broadcast', 'control', 'private'][mode]}`; c.layer('Network Time Protocol', o, n).f('Stratum', b[o + 1]); return; }
    case 'Syslog': { const t = text(b, o, Math.min(n, 300)); c.proto = 'Syslog'; c.info = t.replace(/\s+/g, ' ').slice(0, 160); c.layer('Syslog message', o, n).f('Message', t); return; }
    case 'TFTP': {
      const op = u16(b, o); const ops = { 1: 'Read Request', 2: 'Write Request', 3: 'Data', 4: 'Acknowledgement', 5: 'Error', 6: 'Option Ack' };
      c.proto = 'TFTP';
      let info = ops[op] || `opcode ${op}`;
      if (op === 1 || op === 2) info += `, File: ${text(b, o + 2, n - 2).split('.')[0] === '' ? '' : Buffer.from(b.subarray(o + 2, end)).toString('latin1').split('\0')[0]}`;
      if (op === 3 || op === 4) info += `, Block: ${u16(b, o + 2)}`;
      if (op === 5) { info += `, ${Buffer.from(b.subarray(o + 4, end)).toString('latin1').split('\0')[0]}`; c.warn = true; }
      c.info = info; c.layer('Trivial File Transfer Protocol', o, n).f('Opcode', ops[op] || op);
      return;
    }
    case 'SNMP': case 'SNMP-Trap': c.proto = name; c.info = 'SNMP message'; c.layer('Simple Network Management Protocol', o, n); return;
    case 'HTTP': case 'FTP': case 'SMTP': case 'POP3': case 'IMAP': case 'Telnet': {
      c.proto = name;
      const t = name === 'Telnet' ? head.replace(/\.+/g, ' ').trim() : text(b, o, Math.min(n, 200)).split(/\r?\n/)[0];
      c.info = t ? t.slice(0, 120) : `${n} bytes`;
      c.layer(name, o, n).f('Data', t.slice(0, 200));
      return;
    }
    case 'VXLAN': c.proto = 'VXLAN'; c.info = `VNI ${(u32(b, o + 4) >>> 8)}`; c.layer('Virtual eXtensible LAN', o, 8).f('VNI', u32(b, o + 4) >>> 8); return;
    case 'SSDP': c.proto = 'SSDP'; c.info = text(b, o, 120).split(/\r?\n/)[0]; c.layer('Simple Service Discovery Protocol', o, n); return;
    case 'NBNS': c.proto = 'NBNS'; c.info = 'NetBIOS name service'; c.layer('NetBIOS Name Service', o, n); return;
    case 'HSRP': c.proto = 'HSRP'; c.info = `Hello group ${b[o + 6]} priority ${b[o + 5]}`; c.layer('Cisco Hot Standby Router Protocol', o, n); return;
    case 'RADIUS': { const codes = { 1: 'Access-Request', 2: 'Access-Accept', 3: 'Access-Reject', 4: 'Accounting-Request', 5: 'Accounting-Response', 11: 'Access-Challenge' }; c.proto = 'RADIUS'; c.info = codes[b[o]] || `code ${b[o]}`; c.layer('RADIUS', o, n); return; }
    default:
      c.proto = name;
      c.info = `${c.info}`;
      c.layer(name, o, n);
  }
}

function httpLayer(b, o, n, c, head) {
  const t = text(b, o, Math.min(n, 2000));
  const lines = t.split(/\r?\n/);
  c.proto = 'HTTP';
  c.info = lines[0].slice(0, 160);
  const L = c.layer('Hypertext Transfer Protocol', o, n);
  for (const l of lines.slice(0, 30)) { if (!l) break; L.f('', l); }
  if (/^HTTP\/1\.[01] [45]\d\d/.test(head)) c.warn = true;
}

function tlsHello(b, o, end, c) {
  c.proto = 'TLS';
  let sni = '';
  try {
    let p = o + 5 + 4 + 2 + 32;
    p += 1 + b[p];
    p += 2 + u16(b, p);
    p += 1 + b[p];
    const extEnd = p + 2 + u16(b, p); p += 2;
    while (p + 4 <= extEnd && p + 4 <= end) {
      const t = u16(b, p); const l = u16(b, p + 2);
      if (t === 0) { sni = text(b, p + 9, u16(b, p + 7)); break; }
      p += 4 + l;
    }
  } catch { /* 잘림 */ }
  c.info = `Client Hello${sni ? ` (SNI=${sni})` : ''}`;
  c.layer('Transport Layer Security', o, end - o).f('Handshake', 'Client Hello').f('Server name', sni || '-');
}

function dnsName(b, o, start, depth = 0) {
  const labels = [];
  let p = o; let jumped = false; let next = o;
  for (let i = 0; i < 64 && p < b.length; i++) {
    const len = b[p];
    if (len === 0) { if (!jumped) next = p + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (!jumped) next = p + 2;
      p = start + (((len & 0x3f) << 8) | b[p + 1]); jumped = true;
      if (depth++ > 10) break;
      continue;
    }
    labels.push(Buffer.from(b.subarray(p + 1, p + 1 + len)).toString('latin1'));
    p += 1 + len;
  }
  return { name: labels.join('.') || '<Root>', next };
}

function dns(b, o, end, c, name) {
  const id = u16(b, o); const fl = u16(b, o + 2); const qd = u16(b, o + 4); const an = u16(b, o + 6);
  const isResp = !!(fl & 0x8000); const rcode = fl & 15;
  c.proto = name;
  const L = c.layer(`Domain Name System (${isResp ? 'response' : 'query'})`, o, end - o).f('Transaction ID', hex4(id)).f('Questions', qd).f('Answers', an);
  let p = o + 12; const qs = [];
  for (let i = 0; i < qd && i < 8 && p < end; i++) {
    const q = dnsName(b, p, o); const t = u16(b, q.next);
    qs.push(`${DNS_TYPES[t] || t} ${q.name}`); L.f('Query', `${q.name} ${DNS_TYPES[t] || t}`);
    p = q.next + 4;
  }
  const ans = [];
  for (let i = 0; i < an && i < 16 && p < end; i++) {
    const a = dnsName(b, p, o); const t = u16(b, a.next); const rl = u16(b, a.next + 8); const r = a.next + 10;
    let v = '';
    if (t === 1 && rl === 4) v = ip4(b, r);
    else if (t === 28 && rl === 16) v = ip6(b, r);
    else if (t === 5 || t === 12 || t === 2) v = dnsName(b, r, o).name;
    if (v) { ans.push(`${DNS_TYPES[t]} ${v}`); L.f('Answer', `${a.name} ${DNS_TYPES[t] || t} ${v}`); }
    p = r + rl;
  }
  const rc = ['', 'FormErr', 'ServFail', 'NXDomain', 'NotImp', 'Refused'][rcode] || (rcode ? `rcode ${rcode}` : '');
  if (rc) c.warn = true;
  c.info = `${isResp ? 'Standard query response' : 'Standard query'} ${hex4(id)} ${qs.join(', ')}${ans.length ? ' ' + ans.join(' ') : ''}${rc ? ' ' + rc : ''}`.slice(0, 200);
}

function dhcp(b, o, end, c) {
  c.proto = 'DHCP';
  const op = b[o]; const xid = u32(b, o + 4);
  const yiaddr = ip4(b, o + 16); const chaddr = mac(b, o + 28);
  const L = c.layer('Dynamic Host Configuration Protocol', o, end - o)
    .f('Message type', op === 1 ? 'Boot Request (1)' : 'Boot Reply (2)').f('Transaction ID', `0x${xid.toString(16)}`)
    .f('Client IP', ip4(b, o + 12)).f('Your (client) IP', yiaddr).f('Next server IP', ip4(b, o + 20)).f('Relay agent IP', ip4(b, o + 24)).f('Client MAC', chaddr);
  let type = 0; let host = '';
  if (u32(b, o + 236) === 0x63825363) {
    let p = o + 240;
    for (let i = 0; i < 80 && p < end; i++) {
      const t = b[p];
      if (t === 255) break;
      if (t === 0) { p++; continue; }
      const l = b[p + 1]; const v = p + 2;
      if (t === 53) type = b[v];
      else if (t === 12) host = text(b, v, l);
      else if (t === 50) L.f('Requested IP', ip4(b, v));
      else if (t === 54) L.f('DHCP server', ip4(b, v));
      else if (t === 51) L.f('Lease time', tf`${u32(b, v)}초`);
      else if (t === 1) L.f('Subnet mask', ip4(b, v));
      else if (t === 3) L.f('Router', ip4(b, v));
      else if (t === 6) L.f('DNS', [...Array(Math.floor(l / 4)).keys()].map((k) => ip4(b, v + k * 4)).join(', '));
      else if (t === 66) L.f('TFTP server', text(b, v, l));
      else if (t === 67) L.f('Boot file', text(b, v, l));
      else if (t === 60) L.f('Vendor class', text(b, v, l));
      p = v + l;
    }
  }
  if (host) L.f('Host name', host);
  if (type) L.f('DHCP message type', `${DHCP_TYPES[type] || type} (${type})`);
  c.info = `DHCP ${DHCP_TYPES[type] || 'BOOTP'} - Transaction ID 0x${xid.toString(16)}${yiaddr !== '0.0.0.0' ? `  IP ${yiaddr}` : ''}  ${chaddr}${host ? ` (${host})` : ''}`;
  if (type === 6 || type === 4) c.warn = true;
}

// ---------- pcap / pcapng 파일 ----------
function writePcap(packets, linktype) {
  const head = Buffer.alloc(24);
  head.writeUInt32LE(0xa1b2c3d4, 0); head.writeUInt16LE(2, 4); head.writeUInt16LE(4, 6);
  head.writeInt32LE(0, 8); head.writeUInt32LE(0, 12); head.writeUInt32LE(262144, 16); head.writeUInt32LE(linktype, 20);
  const parts = [head];
  for (const p of packets) {
    const h = Buffer.alloc(16);
    const sec = Math.floor(p.ts / 1000); const usec = Math.round((p.ts - sec * 1000) * 1000);
    h.writeUInt32LE(sec >>> 0, 0); h.writeUInt32LE(Math.min(999999, usec), 4); h.writeUInt32LE(p.data.length, 8); h.writeUInt32LE(p.len, 12);
    parts.push(h, p.data);
  }
  return Buffer.concat(parts);
}

function readCaptureFile(buf) {
  if (buf.length < 24) throw new Error(tx('파일이 너무 짧습니다.'));
  const m = buf.readUInt32LE(0);
  if (m === 0x0a0d0d0a) return readPcapng(buf);
  let le; let nano = false;
  if (m === 0xa1b2c3d4) le = true; else if (m === 0xd4c3b2a1) le = false;
  else if (m === 0xa1b23c4d) { le = true; nano = true; } else if (m === 0x4d3cb2a1) { le = false; nano = true; }
  else throw new Error(tx('pcap 또는 pcapng 파일이 아닙니다.'));
  const r32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const linktype = r32(20) & 0x0fffffff;
  const packets = [];
  let o = 24;
  while (o + 16 <= buf.length) {
    const sec = r32(o); const frac = r32(o + 4); const incl = r32(o + 8); const orig = r32(o + 12);
    if (incl > 262144 || o + 16 + incl > buf.length) break;
    packets.push({ ts: sec * 1000 + (nano ? frac / 1e6 : frac / 1000), len: orig, data: Buffer.from(buf.subarray(o + 16, o + 16 + incl)) });
    o += 16 + incl;
  }
  return { linktype, packets };
}

function readPcapng(buf) {
  let o = 0; let le = true; const ifaces = []; const packets = [];
  const r32 = (x) => (le ? buf.readUInt32LE(x) : buf.readUInt32BE(x));
  const r16 = (x) => (le ? buf.readUInt16LE(x) : buf.readUInt16BE(x));
  while (o + 12 <= buf.length) {
    let type = buf.readUInt32LE(o);
    if (type === 0x0a0d0d0a) { le = buf.readUInt32LE(o + 8) === 0x1a2b3c4d; }
    type = r32(o);
    const len = r32(o + 4);
    if (len < 12 || o + len > buf.length) break;
    if (type === 1) {
      const lt = r16(o + 8);
      let res = 1e6; // 기본: 마이크로초
      let p = o + 16;
      while (p + 4 <= o + len - 4) {
        const code = r16(p); const ol = r16(p + 2);
        if (code === 0) break;
        if (code === 9 && ol >= 1) { const v = buf[p + 4]; res = v & 0x80 ? 2 ** (v & 0x7f) : 10 ** v; }
        p += 4 + Math.ceil(ol / 4) * 4;
      }
      ifaces.push({ linktype: lt, res });
    } else if (type === 6) {
      const ifc = ifaces[r32(o + 8)] || { linktype: 1, res: 1e6 };
      const ts = r32(o + 12) * 2 ** 32 + r32(o + 16);
      const cap = r32(o + 20); const orig = r32(o + 24);
      packets.push({ ts: (ts / ifc.res) * 1000, len: orig, data: Buffer.from(buf.subarray(o + 28, o + 28 + cap)), linktype: ifc.linktype });
    } else if (type === 3) {
      const ifc = ifaces[0] || { linktype: 1 };
      const orig = r32(o + 8);
      packets.push({ ts: 0, len: orig, data: Buffer.from(buf.subarray(o + 12, o + 12 + Math.min(orig, len - 16))), linktype: ifc.linktype });
    }
    o += len;
  }
  const linktype = ifaces.length ? ifaces[0].linktype : 1;
  return { linktype, packets };
}

module.exports = { dissect, writePcap, readCaptureFile, LINKTYPE, ip6 };

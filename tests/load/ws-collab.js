import http from "k6/http";
import ws from "k6/ws";
import { check, sleep } from "k6";

const API_URL = __ENV.API_URL || "http://localhost:4000";
const WS_URL = __ENV.WS_URL || "ws://localhost:4000";
const PASSWORD = __ENV.PASSWORD || "password123";

export const options = {
  scenarios: {
    collaborative_doc: {
      executor: "ramping-vus",
      stages: [
        { duration: "30s", target: 100 },
        { duration: "1m", target: 500 },
        { duration: "30s", target: 0 }
      ]
    }
  },
  thresholds: {
    ws_connecting: ["p(95)<300"],
    checks: ["rate>0.95"]
  }
};

function auth(vu) {
  const email = `load-${vu}@example.com`;
  const register = http.post(`${API_URL}/api/auth/register`, JSON.stringify({
    email,
    name: `Load User ${vu}`,
    password: PASSWORD
  }), {
    headers: { "Content-Type": "application/json" }
  });

  if (register.status === 201) {
    return register.json();
  }

  const login = http.post(`${API_URL}/api/auth/login`, JSON.stringify({
    email,
    password: PASSWORD
  }), {
    headers: { "Content-Type": "application/json" }
  });
  return login.json();
}

function createDocument(accessToken) {
  const response = http.post(`${API_URL}/api/documents`, JSON.stringify({
    title: "k6 load document"
  }), {
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`
    }
  });
  return response.json("document.id");
}

export function setup() {
  const owner = auth("owner");
  const documentId = createDocument(owner.accessToken);
  return { documentId };
}

export default function(data) {
  const user = auth(__VU);
  const url = `${WS_URL}/ws/documents/${data.documentId}?token=${user.accessToken}`;

  const result = ws.connect(url, null, (socket) => {
    socket.on("open", () => {
      check(true, { "ws opened": (value) => value === true });
    });

    socket.setInterval(() => {
      socket.ping();
    }, 5000);

    socket.setTimeout(() => {
      socket.close();
    }, 20000);
  });

  check(result, {
    "upgrade status is 101": (response) => response && response.status === 101
  });
  sleep(1);
}

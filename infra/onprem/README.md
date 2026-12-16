# Freefall on-prem Helm chart (skeleton)

Deploys the gateway (StatefulSet with a SQLite volume, Service, optional Ingress) and
an optional vLLM model server for open-weight models, for enterprises that must keep
audio, screen context and model inference inside their own network.

```sh
kubectl create secret generic freefall-gateway-secrets \
  --from-literal=FREEFALL_JWT_HS256_SECRET="$(openssl rand -hex 32)" \
  --from-literal=FREEFALL_OPERATOR_TOKEN="$(openssl rand -hex 24)"
helm lint freefall
helm template freefall freefall --set modelServer.enabled=true
helm upgrade --install freefall freefall -n freefall --create-namespace \
  --set gateway.image.repository=registry.internal/freefall/gateway \
  --set ingress.host=freefall.corp.internal
```

Then register an `openai-compatible` provider with workspace model config pointing at
the in-cluster endpoint (`http://<release>-models:8000/v1`) and hosting `on-prem`.
Full steps and residency notes: `docs/DEPLOYMENT.md`.

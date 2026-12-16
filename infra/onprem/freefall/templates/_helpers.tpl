{{- define "freefall.name" -}}{{ .Release.Name }}{{- end -}}
{{- define "freefall.labels" -}}
app.kubernetes.io/part-of: freefall
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

# @trustgraph/cloud-config

Configuration generator for TrustGraph cloud deployments. Generates
Kubernetes resource definitions for supported cloud platforms by
communicating with the TrustGraph configuration API.

## Usage

```
npx @trustgraph/cloud-config --platform <id>
```

## Platforms

| ID    | Platform                            |
|-------|-------------------------------------|
| `gke` | Google Kubernetes Engine (GKE)      |
| `aks` | Azure Kubernetes Service (AKS)      |
| `eks` | Amazon Elastic Kubernetes Service   |
| `scw` | Scaleway Kubernetes                 |
| `ovh` | OVHCloud Kubernetes                 |
| `ali` | Alibaba Cloud Kubernetes (ACK)      |

## Options

| Option             | Description                              |
|--------------------|------------------------------------------|
| `-p, --platform`   | Cloud platform (required)                |
| `-v, --version`    | Template version (e.g. 2.11)             |
| `--latest-stable`  | Use the latest stable version (default)  |
| `--latest`         | Use the latest version (may be unstable) |
| `-o, --output`     | Output file (default: `resources.yaml`)  |
| `-a, --api`        | API base URL                             |
| `-h, --help`       | Show help                                |

## Examples

Generate GKE resources using the latest stable version:

```
npx @trustgraph/cloud-config --platform gke
```

Generate EKS resources using a specific version:

```
npx @trustgraph/cloud-config --platform eks --version 2.11
```

Generate AKS resources using the latest version:

```
npx @trustgraph/cloud-config --platform aks --latest
```

## License

Apache-2.0

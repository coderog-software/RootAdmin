// Command terraform-provider-rootadmin is the Terraform and OpenTofu provider
// for RootAdmin. It only talks to the panel's REST API.
package main

import (
	"context"
	"flag"
	"log"

	"github.com/hashicorp/terraform-plugin-framework/providerserver"

	"github.com/coderog-software/rootadmin/terraform-provider/internal/provider"
)

// Set at release time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	var debug bool
	flag.BoolVar(&debug, "debug", false, "run with support for debuggers such as delve")
	flag.Parse()
	err := providerserver.Serve(context.Background(), provider.New(version), providerserver.ServeOpts{
		Address: "registry.terraform.io/coderog-software/rootadmin",
		Debug:   debug,
	})
	if err != nil {
		log.Fatal(err)
	}
}

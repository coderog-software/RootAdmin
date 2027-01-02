package provider

import (
	"context"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/providerserver"
	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
)

// The framework checks every schema (defaults, plan modifiers, types) when
// Terraform asks for them; a mistake there would break every plan.
func TestSchemasAreValid(t *testing.T) {
	server := providerserver.NewProtocol6(New("test")())()
	res, err := server.GetProviderSchema(context.Background(), &tfprotov6.GetProviderSchemaRequest{})
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range res.Diagnostics {
		t.Errorf("%s: %s", d.Summary, d.Detail)
	}
	want := []string{"rootadmin_project", "rootadmin_env_var", "rootadmin_addon", "rootadmin_addon_link", "rootadmin_domain"}
	for _, name := range want {
		if _, ok := res.ResourceSchemas[name]; !ok {
			t.Errorf("missing resource %s", name)
		}
	}
	if _, ok := res.DataSourceSchemas["rootadmin_server"]; !ok {
		t.Error("missing data source rootadmin_server")
	}
}
